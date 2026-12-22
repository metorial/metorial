import { createHash } from 'node:crypto';
import {
  createApiServiceError,
  parseWithServiceError,
  pruneSeenEntries,
  SlateTrigger,
  seenEntryKey,
  seenEntrySchema,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const timestamp = z.iso.datetime({ offset: true });
const millis = z.number().int().nonnegative();
const modelSchema = z.object({
  id: z.string().min(1),
  name: z.string().nullable(),
  state: z.string().nullable(),
  created: timestamp.nullable(),
  modified: timestamp.nullable()
});
const page = z.object({
  nextOffset: z.string().nullish(),
  results: z.array(modelSchema)
});
const eventSchema = z.object({
  action: z.enum(['created', 'updated']),
  modelId: modelSchema.shape.id,
  name: modelSchema.shape.name,
  state: modelSchema.shape.state,
  occurredAt: timestamp
});
const overlap = 60 * 60_000;
const maxPages = 8;
const pageSize = 250;
const maxRecentOffsets = maxPages * 2;
// Up to two events per model, eight pages per poll and four polls per overlap.
const maxSeen = pageSize * 2 * maxPages * 4;
const checkpoint = z
  .object({
    connection: z.string(),
    started: millis,
    through: millis,
    scan: z
      .object({
        until: millis,
        offset: z.string().min(1),
        recentOffsets: z.array(z.string().min(1)).max(maxRecentOffsets)
      })
      .optional(),
    seen: z.array(seenEntrySchema).max(maxSeen)
  })
  .refine(
    state =>
      state.started <= state.through && (!state.scan || state.scan.until > state.through)
  );
const eventId = (event: z.infer<typeof eventSchema>) =>
  `${event.modelId}:${event.action}:${event.occurredAt}`;
const fingerprint = (token: string) => createHash('sha256').update(token).digest('hex');

export const modelActivity = triggerGroup(spec, {
  key: 'model_activity',
  name: 'Model Activity',
  description: 'Observe new and updated models visible to your Matterport account.',
  eventSchema
})
  .routingMatchers(async ctx =>
    ctx.auth?.token ? [{ credentialId: fingerprint(ctx.auth.tokenId ?? ctx.auth.token) }] : []
  )
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      if (!ctx.auth?.token) throw createApiServiceError('Connect a Matterport account.');
      // OAuth access tokens rotate; checkpoint state is already scoped to a connection.
      const connection =
        ctx.auth.authType === 'bearer'
          ? 'oauth'
          : fingerprint(ctx.auth.tokenId ?? ctx.auth.token);
      const client = new Client(ctx.auth);
      const previous =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              checkpoint,
              ctx.input.state,
              'Invalid saved Matterport checkpoint.'
            );
      const state = previous?.connection === connection ? previous : null;
      const now = Date.now();
      if (!state)
        return {
          events: [],
          updatedState: { connection, started: now, through: now, seen: [] }
        };
      if (!state.scan && now <= state.through) return { events: [] };
      const cutoff = Math.max(state.started, state.through - overlap);
      const until = state.scan?.until ?? now;
      const range = `[${new Date(cutoff).toISOString()} TO ${new Date(until).toISOString()}]`;
      const query = `created:${range} OR modified:${range}`;
      const seen = new Map(state.seen.map(entry => [entry.key, entry]));
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      let offset = state.scan?.offset;
      const offsets = new Set(state.scan?.recentOffsets);
      if (offset) offsets.add(offset);

      for (let index = 0; index < maxPages; index++) {
        const result = parseWithServiceError(
          page,
          await client.searchModels(query, { include: 'inactive', pageSize, offset }),
          'Matterport returned invalid model activity data.'
        );
        for (const model of result.results) {
          for (const [action, date] of [
            ['created', model.created],
            ['updated', model.modified]
          ] as const) {
            if (!date) continue;
            const at = Date.parse(date);
            if (at < cutoff || at >= until) continue;
            if (action === 'updated' && model.created && at <= Date.parse(model.created))
              continue;
            const payload = {
              action,
              modelId: model.id,
              name: model.name,
              state: model.state,
              occurredAt: new Date(at).toISOString()
            };
            const idempotencyKey = eventId(payload);
            const key = seenEntryKey(idempotencyKey);
            if (seen.has(key)) continue;
            seen.set(key, { key, at });
            events.push({ payload, idempotencyKey });
          }
        }
        if (!result.nextOffset) {
          offset = undefined;
          break;
        }
        if (offsets.has(result.nextOffset))
          throw createApiServiceError('Matterport repeated a model search cursor.');
        offset = result.nextOffset;
        offsets.add(offset);
      }
      // Matterport cursors must be resumed with exactly the same search parameters.
      const scan = offset
        ? { until, offset, recentOffsets: [...offsets].slice(-maxRecentOffsets) }
        : undefined;
      events.sort((left, right) =>
        left.payload.occurredAt.localeCompare(right.payload.occurredAt)
      );
      return {
        events,
        updatedState: {
          connection,
          started: state.started,
          through: scan ? state.through : until,
          ...(scan ? { scan } : {}),
          seen: pruneSeenEntries(seen.values(), {
            cutoff: scan ? cutoff : until - overlap,
            maxEntries: maxSeen,
            onOverflow: dropped =>
              ctx.warn(`matterport_model_activity_dedup_limit: ${dropped}`)
          })
        }
      };
    }
  })
  .build();

export const modelActivityTriggers = (
  [
    { action: 'created', key: 'model_created', name: 'Model Created' },
    { action: 'updated', key: 'model_updated', name: 'Model Updated' }
  ] as const
).map(({ action, key, name }) => {
  const schema = eventSchema.extend({ action: z.literal(action) });
  return SlateTrigger.create(spec, { key, name })
    .triggerGroup(modelActivity)
    .input(schema)
    .output(schema)
    .eventAttributes(['modelId', 'state'])
    .matches(payload => schema.safeParse(payload).success)
    .map(async ({ input }) => ({ type: `model.${action}`, id: eventId(input), output: input }))
    .build();
});
