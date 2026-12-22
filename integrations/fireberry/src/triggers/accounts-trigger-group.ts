import { createHash } from 'node:crypto';
import { createApiServiceError, triggerGroup } from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const pageSize = 500;
const requestBudget = 12;
const settleMs = 120_000;
const hourMs = 3_600_000;
export const changes = ['created', 'updated'] as const;
const dates = { created: 'createdon', updated: 'modifiedon' } as const;
const timeSchema = z.iso.datetime({ offset: true });
const providerTime = z
  .string()
  // Fireberry documents datetime fields as UTC; some records omit the zone.
  .transform(time => (/^[0-9T: .-]+$/.test(time) ? `${time.replace(' ', 'T')}Z` : time))
  .pipe(timeSchema);
const idSchema = z.guid().toLowerCase();
const accountSchema = z
  .object({
    _id: idSchema.optional(),
    accountid: idSchema.optional(),
    accountname: z.string().nullish(),
    createdon: providerTime,
    modifiedon: providerTime.nullish()
  })
  .transform(({ _id, accountid, ...account }, ctx) => {
    const accountId = _id ?? accountid;
    if (!accountId || (_id && accountid && _id !== accountid)) {
      ctx.addIssue({ code: 'custom', message: 'Invalid account ID in Fireberry query row.' });
      return z.NEVER;
    }
    return { ...account, accountId };
  });
const pageSchema = z.object({
  data: z.array(accountSchema),
  pageNumber: z.number().int().positive(),
  isLastPage: z.boolean()
});
const stateSchema = z.object({
  from: z.number().int().min(0).max(8.64e15),
  pending: z
    .object({
      until: z.number().int().min(0).max(8.64e15),
      change: z.enum(changes),
      afterId: idSchema.nullable()
    })
    .optional()
});
export const eventSchema = z.object({
  change: z.enum(changes),
  accountId: idSchema,
  name: z.string().nullish(),
  occurredAt: timeSchema
});
export const eventId = (event: z.infer<typeof eventSchema>) =>
  `account:${event.accountId}:${event.change}:${Date.parse(event.occurredAt)}`;

export const accountEvents = triggerGroup(spec, {
  key: 'accounts',
  name: 'Accounts',
  description: 'Check Fireberry for new accounts and changes to existing accounts.',
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const now = Date.now();
      if (ctx.input.state == null) return { events: [], updatedState: { from: now } };
      const state = stateSchema.safeParse(ctx.input.state);
      if (!state.success)
        throw createApiServiceError('Invalid saved Fireberry polling checkpoint.');
      const { from, pending } = state.data;
      const until = pending?.until ?? Math.min(now - settleMs, from + hourMs);
      if (pending && (until <= from || until > from + hourMs)) {
        throw createApiServiceError('Invalid Fireberry polling window.');
      }
      if (until <= from) return { events: [] };
      const start = new Date(from).toISOString();
      const end = new Date(until).toISOString();
      const client = new Client(ctx.auth.token);
      const events = new Map<string, z.infer<typeof eventSchema>>();
      let change = pending?.change ?? 'created';
      let afterId = pending?.afterId ?? null;
      let finished = false;
      const seenCursors = new Set<string>();
      if (afterId) seenCursors.add(afterId);

      for (let request = 0; request < requestBudget; request++) {
        const fieldName = dates[change];
        // The v3 query's primary-key order and exclusive comparison share a
        // provider ordering. Never compare GUID ordering locally or advance an offset.
        const raw = await client.queryV3({
          objectType: 1,
          fields: ['accountid', 'accountname', 'createdon', 'modifiedon'].map(name => ({
            name
          })),
          filter: [
            {
              type: 'AND',
              conditions: [
                { fieldName, operator: 'ge', value: start },
                { fieldName, operator: 'lt', value: end },
                ...(afterId
                  ? [{ fieldName: 'accountid', operator: 'gt', value: afterId }]
                  : [])
              ]
            }
          ],
          orderBy: [{ name: 'accountid', order: 'asc' }],
          pageNumber: 1,
          pageSize
        });
        const page = pageSchema.safeParse(raw);
        if (!page.success || page.data.pageNumber !== 1 || page.data.data.length > pageSize) {
          throw createApiServiceError('Fireberry returned an invalid account query page.');
        }
        const ids = page.data.data.map(account => account.accountId);
        if (new Set(ids).size !== ids.length || ids.some(id => seenCursors.has(id))) {
          throw createApiServiceError('Fireberry did not honor the account ID cursor.');
        }
        for (const account of page.data.data) {
          const occurredAt = account[fieldName];
          if (!occurredAt) continue;
          const timestamp = Date.parse(occurredAt);
          if (timestamp < from || timestamp >= until) continue;
          if (change === 'updated' && timestamp <= Date.parse(account.createdon)) continue;
          const event = {
            change,
            occurredAt,
            accountId: account.accountId,
            name: account.accountname
          };
          events.set(eventId(event), event);
        }
        if (page.data.isLastPage) {
          if (change === 'updated') {
            finished = true;
            break;
          }
          change = 'updated';
          afterId = null;
          seenCursors.clear();
        } else {
          const lastId = ids.at(-1);
          if (!lastId)
            throw createApiServiceError(
              'Fireberry returned a nonterminal account page without a cursor.'
            );
          afterId = lastId;
          seenCursors.add(lastId);
        }
      }
      return {
        events: Array.from(events, ([idempotencyKey, payload]) => ({
          idempotencyKey,
          payload
        })),
        updatedState: finished
          ? { from: until }
          : { from, pending: { until, change, afterId } }
      };
    }
  })
  .routingMatchers(async ctx => {
    const token = ctx.auth.token.trim();
    return token ? [{ connection: createHash('sha256').update(token).digest('hex') }] : [];
  })
  .build();
