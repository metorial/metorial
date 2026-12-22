import {
  assertNewPageToken,
  createApiServiceError,
  pruneSeenEntries,
  SlateTrigger,
  seenEntryKey,
  seenEntrySchema,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { createClient } from '../lib/helpers';
import { spec } from '../spec';
import {
  gorgiasDatetime,
  gorgiasTime,
  resolveGorgiasAccount,
  ticketWebhookTopics
} from './ticket-webhooks';

const families = {
  ticket_activity: ['ticket-'],
  ticket_message_events: ['ticket-message-'],
  customer_events: ['customer-'],
  satisfaction_survey_events: ['satisfaction-survey-'],
  facebook_events: ['facebook-']
} as const;
const deferredToWebhook = new Set<string>(ticketWebhookTopics);
const matchesType = (type: string, key: keyof typeof families) =>
  !deferredToWebhook.has(type) &&
  (key !== 'ticket_activity' || !type.startsWith('ticket-message-')) &&
  families[key].some(prefix => type.startsWith(prefix));
// Log rows can appear late, so each window rereads the previous five minutes.
const overlap = 5 * 60 * 1000;
const seenLimit = 5_000;
const epochMillis = z.number().int().min(0).max(8_640_000_000_000_000);
const checkpoint = z
  .object({
    account: z.string().min(1),
    from: epochMillis,
    since: epochMillis.optional(),
    seen: z.array(seenEntrySchema).default([]),
    continuation: z.object({ end: epochMillis, cursor: z.string().min(1) }).optional()
  })
  .refine(value => !value.continuation || value.continuation.end > value.from);
const event = z.looseObject({
  id: z.number().int().positive(),
  type: z.string().min(1),
  created_datetime: gorgiasDatetime,
  object_id: z.number().int().nullish(),
  object_type: z.string().nullish(),
  user_id: z.number().int().nullish()
});
const pageSchema = z.object({
  data: z.array(event).max(100),
  meta: z.object({ next_cursor: z.string().min(1).nullable() })
});
const payload = z.object({ account: z.string().min(1), event });
const eventKey = (account: string, id: number) => JSON.stringify([account, id]);
// HTTP actions saved on macros, rules and messages embed request headers with credentials.
const withoutHeaders = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(withoutHeaders);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => key.toLowerCase() !== 'headers')
      .map(([key, entry]) => [key, withoutHeaders(entry)])
  );
};

export const accountActivity = triggerGroup(spec, {
  key: 'account_activity',
  name: 'Gorgias Account Activity',
  description:
    'Activity from the Gorgias event log, including ticket messages, customers, and satisfaction surveys.',
  eventSchema: payload
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const client = createClient(ctx.config, ctx.auth);
      const account = await resolveGorgiasAccount(client);
      const now = Date.now();
      const saved = checkpoint.safeParse(
        ctx.input.state ?? { account, from: now, since: now }
      );
      if (!saved.success || saved.data.account !== account) {
        throw createApiServiceError(
          'The Gorgias checkpoint does not match the connected account.'
        );
      }
      const start = saved.data.from;
      const end =
        saved.data.continuation?.end ?? Math.min(now - 30_000, start + 60 * 60 * 1000);
      if (end <= start) return { events: [], updatedState: saved.data };
      const since = saved.data.since ?? start;
      const first = Math.max(since, start - overlap);
      const emitted = new Map(saved.data.seen.map(entry => [entry.key, entry]));
      const remember = (retainPrevious: boolean) =>
        pruneSeenEntries(
          [...emitted.values()].map(entry => ({
            ...entry,
            retain: retainPrevious && entry.at < start
          })),
          {
            cutoff: end - overlap,
            maxEntries: seenLimit,
            onOverflow: dropped =>
              ctx.warn({ message: 'Gorgias activity history was trimmed.', dropped })
          }
        );
      const created_datetime = {
        gte: new Date(first).toISOString(),
        lt: new Date(end).toISOString()
      };
      const events = new Map<number, z.output<typeof payload>>();
      const batch = () =>
        [...events.values()].map(payload => ({
          payload,
          idempotencyKey: eventKey(account, payload.event.id)
        }));
      let cursor = saved.data.continuation?.cursor;
      const seen = new Set(cursor ? [cursor] : []);
      for (let page = 0; page < 10; page++) {
        const result = pageSchema.safeParse(
          await client.listEvents({
            cursor,
            limit: 100,
            created_datetime,
            order_by: 'created_datetime:asc'
          })
        );
        if (!result.success)
          throw createApiServiceError('Gorgias returned an invalid activity page.');
        for (const event of result.data.data) {
          const time = gorgiasTime(event.created_datetime);
          if (!Number.isFinite(time))
            throw createApiServiceError('Gorgias returned an invalid activity timestamp.');
          if (
            time < first ||
            time >= end ||
            !(Object.keys(families) as (keyof typeof families)[]).some(key =>
              matchesType(event.type, key)
            )
          )
            continue;
          const safe = { ...event, data: withoutHeaders(event.data) };
          const key = seenEntryKey(eventKey(account, event.id));
          if (emitted.has(key)) continue;
          emitted.set(key, { key, at: time });
          events.set(event.id, { account, event: safe });
        }
        if (result.data.meta.next_cursor === null) {
          return {
            events: batch(),
            updatedState: { account, from: end, since, seen: remember(false) }
          };
        }
        assertNewPageToken(seen, result.data.meta.next_cursor, () =>
          createApiServiceError('Gorgias repeated an activity cursor.')
        );
        cursor = result.data.meta.next_cursor;
      }
      if (!cursor) throw createApiServiceError('Gorgias did not return an activity cursor.');
      // Keep exactly the same range and order while following the provider cursor.
      // The completed time boundary advances only after the final page.
      return {
        events: batch(),
        updatedState: {
          account,
          from: start,
          since,
          seen: remember(true),
          continuation: { end, cursor }
        }
      };
    }
  })
  .routingMatchers(async ctx => [
    { account: await resolveGorgiasAccount(createClient(ctx.config, ctx.auth)) }
  ])
  .build();

export const accountActivityTriggers = (
  Object.keys(families) as (keyof typeof families)[]
).map(key =>
  SlateTrigger.create(spec, {
    key,
    name: key
      .split('_')
      .map(word => `${word[0]?.toUpperCase()}${word.slice(1)}`)
      .join(' ')
  })
    .triggerGroup(accountActivity)
    .input(payload)
    .output(
      payload.extend({
        eventId: z.number(),
        eventType: z.string(),
        occurredAt: z.string(),
        objectId: z.number().nullish(),
        objectType: z.string().nullish(),
        userId: z.number().nullish()
      })
    )
    .eventAttributes(['account', 'eventType', 'objectId', 'objectType', 'userId'])
    .matches(value => {
      const parsed = payload.safeParse(value);
      return parsed.success && matchesType(parsed.data.event.type, key);
    })
    .map(async ({ input }) => ({
      type: `gorgias.${input.event.type}`,
      id: eventKey(input.account, input.event.id),
      output: {
        ...input,
        eventId: input.event.id,
        eventType: input.event.type,
        occurredAt: input.event.created_datetime,
        objectId: input.event.object_id,
        objectType: input.event.object_type,
        userId: input.event.user_id
      }
    }))
    .build()
);
