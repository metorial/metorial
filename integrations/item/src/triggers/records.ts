import { parseWithServiceError, SlateTrigger, seenEntryKey, triggerGroup } from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const overlap = 5 * 60_000;
const pageSize = 200;
const pageBudget = 25;
const typeBudget = 20;

const eventSchema = z.object({
  recordId: z.string(),
  objectType: z.string(),
  name: z.string().nullable(),
  email: z.string().nullable(),
  createdAt: z.string(),
  record: z.record(z.string(), z.unknown())
});
const rowSchema = z.looseObject({
  id: z.union([z.string(), z.number()]),
  name: z.string().nullish(),
  email: z.string().nullish(),
  created_at: z.string().nullish()
});
const stateSchema = z.object({
  account: z.string(),
  startedAt: z.number(),
  through: z.number(),
  seen: z.array(z.tuple([z.string(), z.number()]))
});

export const recordEvents = triggerGroup(spec, {
  key: 'record_events',
  name: 'Records',
  eventSchema
})
  .routingMatchers(async ctx => [{ connection: seenEntryKey(ctx.auth.token) }])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const account = seenEntryKey(ctx.auth.token);
      const saved = parseWithServiceError(
        stateSchema.nullable(),
        ctx.input.state ?? null,
        'The saved Item checkpoint is invalid.'
      );
      const now = Date.now();
      if (!saved || saved.account !== account)
        return {
          events: [],
          updatedState: { account, startedAt: now, through: now, seen: [] }
        };

      const from = Math.max(saved.startedAt, saved.through - overlap);
      const seen = new Map(saved.seen);
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      const client = new Client(ctx.auth);
      const types = await client.getSchema();
      if (types.length > typeBudget) ctx.warn('item_poll_object_types_truncated');
      for (const { slug } of types.slice(0, typeBudget)) {
        for (let page = 0; ; page++) {
          if (page === pageBudget) {
            ctx.warn('item_poll_window_truncated');
            break;
          }
          const { data, pagination } = await client.listObjects(slug, {
            limit: pageSize,
            offset: page * pageSize,
            sortBy: 'created_at',
            sortOrder: 'desc'
          });
          let reachedOlder = false;
          for (const record of data) {
            const row = rowSchema.safeParse(record);
            const at = Date.parse(row.data?.created_at ?? '');
            if (!row.success || !Number.isFinite(at)) continue;
            if (at < from) {
              reachedOlder = true;
              continue;
            }
            const key = `${slug}:${row.data.id}`;
            if (seen.has(key)) continue;
            seen.set(key, at);
            events.push({
              idempotencyKey: key,
              payload: {
                recordId: String(row.data.id),
                objectType: slug,
                name: row.data.name ?? null,
                email: row.data.email ?? null,
                createdAt: row.data.created_at!,
                record
              }
            });
          }
          if (reachedOlder || !(pagination?.has_more ?? data.length === pageSize)) break;
        }
      }
      return {
        events: events.reverse(),
        updatedState: {
          account,
          startedAt: saved.startedAt,
          through: now,
          seen: [...seen].filter(([, at]) => at >= now - overlap)
        }
      };
    }
  })
  .build();

export const recordCreated = SlateTrigger.create(spec, {
  key: 'record_created',
  name: 'Record Created',
  description: 'A new contact, company, or custom object record was created.'
})
  .triggerGroup(recordEvents)
  .input(eventSchema)
  .output(eventSchema)
  .eventAttributes(['objectType', 'recordId'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: 'record.created',
    id: `${input.objectType}:${input.recordId}`,
    output: input
  }))
  .build();
