import {
  getUpstreamErrorStatus,
  parseWithServiceError,
  SlateTrigger,
  seenEntryKey,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { ActiveTrailClient } from '../lib/client';
import { spec } from '../spec';

const day = 24 * 60 * 60_000;
const pageSize = 100;
const pagesPerPoll = 30;
const streams = ['subscribed', 'unsubscribed'] as const;

const eventSchema = z.object({
  eventType: z.enum(streams),
  email: z.string().nullable(),
  mobile: z.string().nullable(),
  contactName: z.string().nullable(),
  occurredAt: z.string().nullable(),
  action: z.string().nullable(),
  source: z.string().nullable(),
  reason: z.string().nullable()
});
const row = z.object({
  action: z.string().nullish(),
  contact_name: z.string().nullish(),
  contact_email: z.string().nullish(),
  contact_mobile: z.string().nullish(),
  date: z.string().nullish(),
  source: z.string().nullish(),
  reason: z.string().nullish()
});
const stateSchema = z.object({
  connection: z.string(),
  baseline: z.boolean(),
  seen: z.array(z.string()),
  scan: z
    .object({
      startedAt: z.number(),
      from: z.number(),
      stream: z.number().int().min(0),
      page: z.number().int().min(1),
      found: z.array(z.string())
    })
    .nullable(),
  through: z.number()
});

const providerDate = (value: number) => new Date(value).toISOString().slice(0, 19);

export const subscriptionEvents = triggerGroup(spec, {
  key: 'subscription_events',
  name: 'Subscription Events',
  description: 'Contacts subscribing to or unsubscribing from your ActiveTrail account.',
  eventSchema
})
  .routingMatchers(async ctx => [{ connection: seenEntryKey(ctx.auth.token) }])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const connection = seenEntryKey(ctx.auth.token);
      const now = Date.now();
      const saved =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'The saved ActiveTrail checkpoint is invalid.'
            );
      // A replaced token may belong to another account, so start over from a new baseline.
      const state =
        saved?.connection === connection
          ? saved
          : { connection, baseline: true, seen: [], scan: null, through: now };

      const scan = state.scan ?? {
        startedAt: now,
        from: state.through - 2 * day,
        stream: 0,
        page: 1,
        found: []
      };
      const known = new Set(state.seen);
      const found = new Set(scan.found);
      const client = new ActiveTrailClient(ctx.auth.token);
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      let { stream, page } = scan;

      for (let request = 0; request < pagesPerPoll && stream < streams.length; request++) {
        const eventType = streams[stream]!;
        const params = {
          fromDate: providerDate(scan.from),
          toDate: providerDate(scan.startedAt + day),
          page,
          limit: pageSize
        };
        let rows: unknown[];
        try {
          rows =
            eventType === 'subscribed'
              ? await client.getSubscribers(params)
              : await client.getUnsubscribers(params);
        } catch (error) {
          // ActiveTrail answers 404 for a date range without data.
          if (getUpstreamErrorStatus(error) !== 404) throw error;
          rows = [];
        }
        for (const raw of rows) {
          const parsed = row.safeParse(raw);
          if (!parsed.success) {
            ctx.warn('activetrail_subscription_row_skipped');
            continue;
          }
          const value = parsed.data;
          const key = seenEntryKey(
            JSON.stringify([
              eventType,
              value.contact_email,
              value.contact_mobile,
              value.date,
              value.action,
              value.source
            ])
          );
          if (found.has(key)) continue;
          found.add(key);
          if (state.baseline || known.has(key)) continue;
          events.push({
            idempotencyKey: key,
            payload: {
              eventType,
              email: value.contact_email ?? null,
              mobile: value.contact_mobile ?? null,
              contactName: value.contact_name ?? null,
              occurredAt: value.date ?? null,
              action: value.action ?? null,
              source: value.source ?? null,
              reason: value.reason ?? null
            }
          });
        }
        if (rows.length < pageSize) {
          stream++;
          page = 1;
        } else {
          page++;
        }
      }

      const finished = stream >= streams.length;
      return {
        events,
        updatedState: finished
          ? {
              connection,
              baseline: false,
              seen: [...found],
              scan: null,
              through: scan.startedAt
            }
          : {
              ...state,
              scan: { ...scan, stream, page, found: [...found] }
            }
      };
    }
  })
  .build();

const createSubscriptionTrigger = (
  eventType: (typeof streams)[number],
  name: string,
  description: string
) =>
  SlateTrigger.create(spec, { key: `contact_${eventType}`, name, description })
    .triggerGroup(subscriptionEvents)
    .input(eventSchema)
    .output(eventSchema)
    .eventAttributes(['email', 'source'])
    .matches(payload => (payload as { eventType?: unknown } | null)?.eventType === eventType)
    .map(async ({ input }) => ({
      type: `contact.${eventType}`,
      id: seenEntryKey(JSON.stringify(input)),
      output: input
    }))
    .build();

export const contactSubscribed = createSubscriptionTrigger(
  'subscribed',
  'Contact Subscribed',
  'A contact subscribed.'
);

export const contactUnsubscribed = createSubscriptionTrigger(
  'unsubscribed',
  'Contact Unsubscribed',
  'A contact unsubscribed.'
);
