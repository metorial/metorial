import { parseWithServiceError, SlateTrigger, triggerGroup } from '@slates/provider';
import { z } from 'zod';
import { Client } from '../lib/client';
import { apolloServiceError } from '../lib/errors';
import { spec } from '../spec';

const pageSize = 100;
const pageBudget = 4;
const settlingMs = 5 * 60_000;
const windowMs = 60 * 60_000;
const dayMs = 24 * windowMs;
const maxTiedIds = 1000;
const id = z.string().regex(/^[a-f0-9]{24}$/i);
const epoch = z
  .number()
  .int()
  .min(dayMs)
  .max(8_640_000_000_000_000 - dayMs);
const timestamp = z.iso.datetime({ offset: true });

// https://docs.apollo.io/reference/list-all-deals
// Illustrated response: https://docs.apollo.io/openapi/apollo-rest-api.json
const dealSchema = z.object({
  id,
  team_id: id,
  created_at: timestamp,
  name: z.string(),
  account_id: id.nullish(),
  owner_id: id.nullish(),
  opportunity_stage_id: id.nullish()
});
const pageSchema = z.object({
  opportunities: z.array(dealSchema).max(pageSize),
  partial_results_only: z.literal(false).optional(),
  pagination: z.object({
    page: z.number().int().positive(),
    total_pages: z.number().int().nonnegative(),
    total_entries: z.number().int().nonnegative()
  })
});
const eventSchema = z.object({
  dealId: id,
  teamId: id,
  name: z.string(),
  createdAt: timestamp,
  accountId: id.nullish(),
  ownerId: id.nullish(),
  stageId: id.nullish()
});
const anchorSchema = z.object({
  page: z.number().int().positive(),
  signature: z.array(z.string().max(80)).length(pageSize),
  lastCreated: epoch,
  tiedIds: z.array(id).min(1).max(maxTiedIds)
});
const checkpointSchema = z
  .object({
    version: z.literal(1),
    teamId: id,
    completedThrough: epoch,
    pending: z.object({ until: epoch, anchor: anchorSchema.optional() }).optional()
  })
  .refine(
    state =>
      !state.pending ||
      (state.pending.until > state.completedThrough &&
        state.pending.until - state.completedThrough <= windowMs)
  );
const profileSchema = z.object({ team_id: id });
const getTeam = async (client: Client) =>
  parseWithServiceError(
    profileSchema,
    await client.getApiProfile(),
    'Apollo did not return a team ID.'
  ).team_id;
const dateOnly = (time: number) => new Date(time).toISOString().slice(0, 10);
const signature = (page: z.infer<typeof pageSchema>) =>
  page.opportunities.map(deal => `${deal.id}:${deal.created_at}`);
const eventKey = (event: z.infer<typeof eventSchema>) => `${event.teamId}:${event.dealId}`;

export const dealEvents = triggerGroup(spec, {
  key: 'deal_events',
  name: 'Deal Events',
  description: 'Watch new deals created in your Apollo workspace.',
  eventSchema
})
  .routingMatchers(async ctx => [{ teamId: await getTeam(new Client(ctx.auth)) }])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const client = new Client(ctx.auth);
      const teamId = await getTeam(client);
      const now = Date.now();
      if (ctx.input.state == null) {
        return { events: [], updatedState: { version: 1, teamId, completedThrough: now } };
      }
      const saved = parseWithServiceError(
        checkpointSchema,
        ctx.input.state,
        'The saved Apollo deal checkpoint is invalid.'
      );
      if (saved.teamId !== teamId) {
        throw apolloServiceError('Re-enable the Apollo deal trigger for this workspace.');
      }
      const from = saved.completedThrough;
      const until = saved.pending?.until ?? Math.min(now - settlingMs, from + windowMs);
      if (until <= from) return { events: [], updatedState: saved };

      let lastTotal = 0;
      const readPage = async (page: number) => {
        const result = parseWithServiceError(
          pageSchema,
          await client.listDealsForPolling({
            // Pad the date-only server filters, then apply exact UTC bounds below.
            createdFrom: dateOnly(from - dayMs),
            createdUntil: dateOnly(until + dayMs),
            sortByField: 'opportunity_created_at',
            sortAscending: true,
            page,
            perPage: pageSize
          }),
          'Apollo returned an invalid or partial deal search page.'
        );
        if (
          result.pagination.page !== page ||
          (page < result.pagination.total_pages && result.opportunities.length !== pageSize) ||
          result.opportunities.some(deal => deal.team_id !== teamId)
        ) {
          throw apolloServiceError(
            'Apollo returned a deal page outside the requested page or workspace.'
          );
        }
        // A deal deleted between two reads moves an unread deal onto a page already read.
        if (result.pagination.total_entries < lastTotal) {
          throw apolloServiceError('The Apollo deal list changed while it was being read.');
        }
        lastTotal = result.pagination.total_entries;
        return result;
      };

      let anchor = saved.pending?.anchor;
      if (anchor) {
        const current = signature(await readPage(anchor.page));
        if (
          current.length !== anchor.signature.length ||
          current.some((row, i) => row !== anchor?.signature[i])
        ) {
          // In a numbered list, movement before the cursor can hide unread records.
          // Restart the same window and let stable IDs suppress rows already delivered.
          ctx.warn('apollo_deal_poll_page_changed');
          return { events: [], updatedState: { ...saved, pending: { until } } };
        }
      }
      let page = anchor ? anchor.page + 1 : 1;
      let lastCreated = anchor?.lastCreated ?? 0;
      const tiedIds = new Set(anchor?.tiedIds);
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      for (let read = 0; read < pageBudget; read++, page++) {
        const result = await readPage(page);
        for (const deal of result.opportunities) {
          const created = Date.parse(deal.created_at);
          if (created < lastCreated || (created === lastCreated && tiedIds.has(deal.id))) {
            throw apolloServiceError(
              'Apollo deal search did not return a stable creation order.'
            );
          }
          if (created !== lastCreated) tiedIds.clear();
          lastCreated = created;
          tiedIds.add(deal.id);
          if (tiedIds.size > maxTiedIds) {
            throw apolloServiceError(
              'Apollo returned too many deals with the same creation timestamp.'
            );
          }
          if (created <= from || created > until) continue;
          const payload = {
            dealId: deal.id,
            teamId,
            name: deal.name,
            createdAt: deal.created_at,
            accountId: deal.account_id,
            ownerId: deal.owner_id,
            stageId: deal.opportunity_stage_id
          };
          events.push({ payload, idempotencyKey: eventKey(payload) });
        }
        if (page >= result.pagination.total_pages || lastCreated > until) {
          anchor = undefined;
          break;
        }
        anchor = { page, signature: signature(result), lastCreated, tiedIds: [...tiedIds] };
      }
      return {
        events,
        updatedState: {
          ...saved,
          completedThrough: anchor ? from : until,
          pending: anchor ? { until, anchor } : undefined
        }
      };
    }
  })
  .build();

export const dealCreated = SlateTrigger.create(spec, {
  key: 'deal_created',
  name: 'Deal Created',
  description: 'A new deal appears in your Apollo workspace.'
})
  .triggerGroup(dealEvents)
  .input(eventSchema)
  .output(eventSchema)
  .eventAttributes(['teamId', 'dealId', 'accountId', 'ownerId', 'stageId'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input }) => ({ type: 'deal.created', id: eventKey(input), output: input }))
  .build();
