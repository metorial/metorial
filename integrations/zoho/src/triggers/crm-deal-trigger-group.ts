import { createApiServiceError, parseWithServiceError, triggerGroup } from 'slates';
import { z } from 'zod';
import { Client } from '../products/crm/lib/client';
import { spec } from '../spec';
import { crmId, dealRow, observedDealEvent } from './event-schemas';

const pageSize = 200;
const pageBudget = 2;
const settleMs = 2 * 60 * 1000;
const epochMillis = z.number().int().min(0).max(253402300799999);
const checkpoint = z
  .object({
    through: epochMillis,
    pending: z
      .object({
        until: epochMillis,
        cursor: z.object({ time: epochMillis, id: crmId })
      })
      .optional()
  })
  .refine(
    ({ through, pending }) =>
      !pending || (pending.cursor.time > through && pending.cursor.time <= pending.until)
  );
const pollState = z.object({
  version: z.literal(1),
  organizationId: crmId,
  apiDomain: z.string(),
  created: checkpoint,
  updated: checkpoint
});
const page = z.object({
  data: z.array(dealRow).max(pageSize),
  info: z.object({ count: z.number().int(), more_records: z.boolean() })
});
const orgDetails = z.object({ org: z.tuple([z.object({ id: crmId })]) });
type Checkpoint = z.infer<typeof checkpoint>;
type Cursor = NonNullable<Checkpoint['pending']>['cursor'];
type DealEvent = z.infer<typeof observedDealEvent>;
const fields = { created: 'Created_Time', updated: 'Modified_Time' } as const;

const resolveOrganization = async (client: Client) =>
  parseWithServiceError(
    orgDetails,
    await client.getOrganization(),
    'Zoho CRM did not return the connected organization ID.'
  ).org[0].id;

const coqlTimestamp = (ms: number) =>
  new Date(ms).toISOString().replace(/(?:\.000)?Z$/, '+00:00');
const strictlyAfter = (left: Cursor, right: Cursor) =>
  left.time > right.time ||
  (left.time === right.time &&
    (left.id.length > right.id.length ||
      (left.id.length === right.id.length && left.id > right.id)));

const pollStream = async (
  client: Client,
  organizationId: string,
  kind: keyof typeof fields,
  current: Checkpoint,
  latestCutoff: number
): Promise<{
  checkpoint: Checkpoint;
  events: { payload: DealEvent; idempotencyKey: string }[];
}> => {
  const until = current.pending?.until ?? latestCutoff;
  const events: { payload: DealEvent; idempotencyKey: string }[] = [];
  if (until <= current.through) return { checkpoint: current, events };

  const field = fields[kind];
  let cursor = current.pending?.cursor;
  for (let i = 0; i < pageBudget; i++) {
    // Keyset pagination never shifts an offset or loses equal-time rows between pages.
    const after = cursor
      ? `(${field} > '${coqlTimestamp(cursor.time)}' or (${field} = '${coqlTimestamp(cursor.time)}' and id > ${cursor.id}))`
      : `${field} > '${coqlTimestamp(current.through)}'`;
    const selectQuery = `select id, Deal_Name, Stage, Created_Time, Modified_Time from Deals where (${after} and ${field} <= '${coqlTimestamp(until)}') order by ${field}, id asc limit 0, ${pageSize}`;
    const raw: unknown = await client.executeCoql({ selectQuery });
    const result = parseWithServiceError(
      page,
      raw,
      'Zoho CRM returned an invalid deal query page.'
    );
    if (
      result.info.count !== result.data.length ||
      (result.info.more_records && !result.data.length)
    ) {
      throw createApiServiceError('Zoho CRM could not advance deal query pagination.');
    }

    for (const row of result.data) {
      const time = Date.parse(row[field]);
      const created = Date.parse(row.Created_Time);
      const modified = Date.parse(row.Modified_Time);
      const next = { time, id: row.id };
      if (
        !Number.isFinite(created) ||
        !Number.isFinite(modified) ||
        time <= current.through ||
        time > until ||
        (cursor && !strictlyAfter(next, cursor)) ||
        modified < created
      ) {
        throw createApiServiceError(
          'Zoho CRM returned a deal outside the ordered query window.'
        );
      }
      cursor = next;
      if (kind === 'updated' && modified === created) continue;

      const type = kind === 'created' ? 'crm.deal.created' : 'crm.deal.updated';
      const eventId = `${type}:${organizationId}:${row.id}:${new Date(time).toISOString()}`;
      events.push({
        idempotencyKey: eventId,
        payload: {
          type,
          eventId,
          deal: {
            organizationId,
            dealId: row.id,
            name: row.Deal_Name,
            stage: row.Stage,
            createdAt: new Date(created).toISOString(),
            modifiedAt: new Date(modified).toISOString()
          }
        }
      });
    }
    if (!result.info.more_records) return { checkpoint: { through: until }, events };
  }
  if (!cursor)
    throw createApiServiceError('Zoho CRM did not return a deal pagination cursor.');
  return { checkpoint: { through: current.through, pending: { until, cursor } }, events };
};

export const crmDealEvents = triggerGroup(spec, {
  key: 'crm_deal_events',
  name: 'Zoho CRM Deal Events',
  description: 'Check Zoho CRM for newly created deals and the latest changes to deals.',
  eventSchema: observedDealEvent
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const client = new Client(ctx.auth);
      const organizationId = await resolveOrganization(client);
      const { apiDomain } = ctx.auth;
      const now = Math.floor(Date.now() / 1000) * 1000;
      if (ctx.input.state == null) {
        return {
          events: [],
          updatedState: {
            version: 1,
            organizationId,
            apiDomain,
            created: { through: now },
            updated: { through: now }
          }
        };
      }
      const state = parseWithServiceError(
        pollState,
        ctx.input.state,
        'The saved Zoho CRM deal checkpoint is invalid.'
      );
      if (state.organizationId !== organizationId || state.apiDomain !== apiDomain) {
        throw createApiServiceError(
          'The Zoho CRM connection does not match the saved deal checkpoint organization and region.'
        );
      }
      const cutoff = now - settleMs;
      const created = await pollStream(
        client,
        organizationId,
        'created',
        state.created,
        cutoff
      );
      const updated = await pollStream(
        client,
        organizationId,
        'updated',
        state.updated,
        cutoff
      );
      if (created.checkpoint.pending || updated.checkpoint.pending)
        ctx.info('zoho_crm_deals_poll_backlog');
      return {
        events: [...created.events, ...updated.events],
        updatedState: { ...state, created: created.checkpoint, updated: updated.checkpoint }
      };
    }
  })
  .routingMatchers(async ctx => [
    {
      apiDomain: ctx.auth.apiDomain,
      organizationId: await resolveOrganization(new Client(ctx.auth))
    }
  ])
  .build();
