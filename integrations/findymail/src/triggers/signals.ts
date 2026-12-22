import { createHash } from 'node:crypto';
import {
  createApiServiceError,
  parseWithServiceError,
  pruneSeenEntries,
  SlateTrigger,
  seenEntrySchema,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { FindymailClient } from '../lib/client';
import { spec } from '../spec';

const day = 24 * 60 * 60 * 1000;
const overlap = 60 * 60 * 1000;
const pageSize = 100;
const pageBudget = 10;
const seenLimit = 10_000;
const timestamp = z.iso.datetime({ offset: true });
const id = z.number().int().positive();
const signalSchema = z
  .object({
    id,
    type: z.string().min(1),
    category: z.string().min(1),
    detected_at: timestamp,
    payload: z.record(z.string(), z.unknown()),
    contact: z.object({ id }).passthrough().nullish(),
    company: z.object({ id }).passthrough().nullish(),
    monitors: z.array(z.object({ id, name: z.string() }).passthrough())
  })
  .passthrough();
const eventSchema = z.object({ signal: signalSchema });
const outputSchema = eventSchema.extend({
  signalId: z.string(),
  signalType: z.string(),
  detectedAt: timestamp,
  monitorIds: z.array(z.string())
});
const pageSchema = z.object({
  data: z.array(signalSchema).max(pageSize),
  meta: z.object({
    current_page: z.number().int().positive(),
    last_page: z.number().int().nonnegative(),
    total: z.number().int().nonnegative()
  })
});
const scanSchema = z.object({
  until: z.number().int(),
  dayStart: z.number().int(),
  page: z.number().int().positive()
});
const stateSchema = z.object({
  startedAt: z.number().int(),
  through: z.number().int(),
  seen: z.array(seenEntrySchema),
  scan: scanSchema.optional()
});
const identity = (token: string) => ({
  credential: createHash('sha256').update(token).digest('hex')
});
const eventId = (signalId: number) => `signal.matched:${signalId}`;
const dayStartOf = (time: number) => Math.floor(time / day) * day;

async function readDayPage(api: FindymailClient, dayStart: number, page: number) {
  const date = new Date(dayStart).toISOString().slice(0, 10);
  const result = parseWithServiceError(
    pageSchema,
    await api.listSignals({ dateFrom: date, dateTo: date, page, perPage: pageSize }),
    'Findymail returned an invalid signal page.'
  );
  const { current_page: currentPage, last_page: lastPage, total } = result.meta;
  const pageLength = Math.max(0, Math.min(pageSize, total - (page - 1) * pageSize));
  if (
    currentPage !== page ||
    (total === 0 ? lastPage > 1 : lastPage !== Math.ceil(total / pageSize)) ||
    result.data.length !== pageLength
  ) {
    throw createApiServiceError(
      'Findymail returned inconsistent signal pagination. Please retry.'
    );
  }
  return result;
}

export const signals = triggerGroup(spec, {
  key: 'signals',
  name: 'Findymail Signals',
  description: 'Watch new matches from monitors your Findymail account can access.',
  eventSchema
})
  .routingMatchers(async ({ auth }) => [identity(auth.token)])
  .polling({
    intervalSeconds: 900,
    async pollEvents(ctx) {
      const { auth, input } = ctx;
      const now = Date.now();
      const prior =
        input.state == null
          ? null
          : parseWithServiceError(
              stateSchema,
              input.state,
              'Invalid Findymail signal checkpoint.'
            );
      const api = new FindymailClient(auth);
      if (!prior) {
        await readDayPage(api, dayStartOf(now), 1);
        return {
          events: [],
          updatedState: { startedAt: now, through: now, seen: [] }
        };
      }
      if (now <= prior.through) return { events: [] };
      const { startedAt } = prior;
      const from = Math.max(startedAt + 1, prior.through - overlap);
      let through = prior.through;
      let scan: z.infer<typeof scanSchema> | undefined = prior.scan ?? {
        until: now,
        dayStart: dayStartOf(from),
        page: 1
      };
      if (
        scan.until <= through ||
        scan.dayStart % day !== 0 ||
        scan.dayStart < dayStartOf(from) ||
        scan.dayStart > dayStartOf(scan.until)
      ) {
        throw createApiServiceError('Invalid Findymail signal scan checkpoint.');
      }

      const seen = new Map(prior.seen.map(entry => [entry.key, entry]));
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      for (let request = 0; request < pageBudget && scan; request++) {
        const { dayStart, page, until }: z.infer<typeof scanSchema> = scan;
        const result = await readDayPage(api, dayStart, page);
        // The date filters are inclusive and day-granular. Keep the time fences fixed
        // across invocations and finish this date before moving to the next one.
        for (const signal of result.data) {
          const at = Date.parse(signal.detected_at);
          const key = eventId(signal.id);
          if (
            at < Math.max(dayStart, from) ||
            at >= dayStart + day ||
            at > until ||
            seen.has(key)
          ) {
            continue;
          }
          seen.set(key, { key, at });
          events.push({ payload: { signal }, idempotencyKey: key });
        }
        if (page < result.meta.last_page) {
          scan = { dayStart, page: page + 1, until };
        } else if (dayStart < dayStartOf(until)) {
          scan = { dayStart: dayStart + day, page: 1, until };
        } else {
          through = until;
          scan = undefined;
        }
      }
      return {
        events: events.sort(
          (a, b) =>
            Date.parse(a.payload.signal.detected_at) -
              Date.parse(b.payload.signal.detected_at) ||
            a.payload.signal.id - b.payload.signal.id
        ),
        updatedState: {
          startedAt,
          through,
          ...(scan && { scan }),
          seen: pruneSeenEntries(seen.values(), {
            cutoff: scan ? Math.min(scan.dayStart, scan.until - overlap) : through - overlap,
            maxEntries: seenLimit,
            onOverflow: dropped =>
              ctx.warn({ message: 'findymail_signal_seen_limit', dropped })
          })
        }
      };
    }
  })
  .build();

export const signalMatched = SlateTrigger.create(spec, {
  key: 'signal_matched',
  name: 'Signal Matched',
  description: 'Fires when a Findymail monitor detects a new buying signal.'
})
  .triggerGroup(signals)
  .input(eventSchema)
  .output(outputSchema)
  .eventAttributes(['signalId', 'signalType', 'monitorIds'])
  .matches(value => eventSchema.safeParse(value).success)
  .map(async ({ input: { signal } }) => ({
    type: 'signal.matched',
    id: eventId(signal.id),
    output: {
      signal,
      signalId: String(signal.id),
      signalType: signal.type,
      detectedAt: signal.detected_at,
      monitorIds: signal.monitors.map(monitor => String(monitor.id))
    }
  }))
  .build();
