import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { ServiceError } from '@lowerdeck/error';
import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  seenEntryKey,
  seenEntrySchema,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { SesClient } from '../lib/client';
import { spec } from '../spec';

const INTERVAL_SECONDS = 900;
const OVERLAP_MS = INTERVAL_SECONDS * 1000;
const WINDOW_MS = 60 * 60_000;
const PAGE_SIZE = 1_000;
const MAX_PAGES = 4;
const MAX_SEEN = 5_000;
const MAX_TOKENS = 500;
const token = z.string().min(1).max(8192);
const accountId = z.string().regex(/^\d{12}$/);
const time = z.number().int().nonnegative();
const emailAddress = z.string().min(1).max(320);
const reason = z.enum(['BOUNCE', 'COMPLAINT']);
const eventSchema = z.object({
  accountId,
  region: z.string().min(1),
  emailAddress,
  reason,
  lastUpdatedAt: z.iso.datetime()
});

// SES's raw JSON uses Unix seconds; the AWS CLI renders the same value as ISO-8601.
// https://docs.aws.amazon.com/ses/latest/APIReference-V2/API_SuppressedDestinationSummary.html
const pageSchema = z.object({
  suppressedDestinations: z
    .array(
      z.object({
        emailAddress,
        reason,
        lastUpdateTime: z.union([
          z.number().positive().max(8_640_000_000_000),
          z.iso.datetime()
        ])
      })
    )
    .max(PAGE_SIZE),
  nextToken: token.optional()
});
const stateSchema = z.object({
  accountId,
  region: z.string().min(1),
  enrolledAt: time,
  through: time,
  seen: z.array(seenEntrySchema).max(MAX_SEEN),
  scan: z
    .object({
      until: time,
      token: token.optional(),
      visited: z.array(z.string().length(43)).max(MAX_TOKENS)
    })
    .optional()
});

const digest = (value: string) => createHash('sha256').update(value).digest('base64url');
const eventId = (event: z.infer<typeof eventSchema>) =>
  digest(
    JSON.stringify([
      event.accountId,
      event.region,
      event.emailAddress,
      event.reason,
      event.lastUpdatedAt
    ])
  );

export const suppressionEvents = triggerGroup(spec, {
  key: 'suppression_events',
  name: 'Account Suppression Events',
  description: 'Watch recently dated entries on the account-level SES suppression list.',
  eventSchema
})
  .polling({
    intervalSeconds: INTERVAL_SECONDS,
    pollEvents: async ctx => {
      const region = ctx.config.region.trim();
      const client = new SesClient({ ...ctx.auth, region });
      const accountId = await client.getCallerAccountId();
      const saved =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'The saved SES suppression checkpoint is invalid.'
            );
      const now = Date.now();
      if (saved?.accountId !== accountId || saved.region !== region)
        return {
          events: [],
          updatedState: { accountId, region, enrolledAt: now, through: now, seen: [] }
        };

      const { enrolledAt, through } = saved;
      const from = Math.max(enrolledAt, through - OVERLAP_MS);
      const until = saved.scan?.until ?? Math.min(now, through + WINDOW_MS);
      if (until <= through) return { events: [] };
      let nextToken: string | undefined = saved.scan?.token;
      const visited = new Set(saved.scan?.visited);
      const seen = new Map(saved.seen.map(entry => [entry.key, entry.at]));
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];

      for (let page = 0; page < MAX_PAGES; page++) {
        if (page > 0) await delay(1_100); // SES allows one request per second.
        let response: Awaited<ReturnType<SesClient['listSuppressedDestinations']>>;
        try {
          // REST JSON query timestamps are RFC 3339, unlike response timestamps.
          // Widen strict server filters by a second and apply exact bounds locally.
          // https://docs.aws.amazon.com/ses/latest/APIReference-V2/API_ListSuppressedDestinations.html
          response = await client.listSuppressedDestinations({
            startDate: new Date(from - 1000).toISOString(),
            endDate: new Date(until + 1000).toISOString(),
            nextToken,
            pageSize: PAGE_SIZE
          });
        } catch (error) {
          if (
            saved.scan &&
            nextToken &&
            error instanceof ServiceError &&
            error.data.upstreamCode === 'InvalidNextTokenException'
          ) {
            // Restart the same window and retain delivered keys. No events from this failed call commit.
            return { events: [], updatedState: { ...saved, scan: { until, visited: [] } } };
          }
          throw error;
        }
        const result = parseWithServiceError(
          pageSchema,
          response,
          'SES returned an invalid suppression page.'
        );
        for (const entry of result.suppressedDestinations) {
          const at =
            typeof entry.lastUpdateTime === 'number'
              ? Math.round(entry.lastUpdateTime * 1000)
              : Date.parse(entry.lastUpdateTime);
          if (at <= enrolledAt || at < from || at > until) continue;
          const payload = {
            accountId,
            region,
            emailAddress: entry.emailAddress,
            reason: entry.reason,
            lastUpdatedAt: new Date(at).toISOString()
          };
          const idempotencyKey = eventId(payload);
          const seenKey = seenEntryKey(idempotencyKey);
          if (seen.has(seenKey)) continue;
          seen.set(seenKey, at);
          events.push({ payload, idempotencyKey });
        }
        nextToken = result.nextToken;
        if (!nextToken) break;
        const key = digest(nextToken);
        if (visited.has(key) || visited.size >= MAX_TOKENS)
          throw createApiServiceError('SES suppression pagination could not safely continue.');
        visited.add(key);
      }

      const checkpoint = nextToken ? through : until;
      const recent = [...seen]
        .filter(([, at]) => at >= checkpoint - OVERLAP_MS)
        .map(([key, at]) => ({ key, at }));
      if (recent.length > MAX_SEEN) {
        // Too many to remember, so continue after this window without looking back into it.
        ctx.warn('aws_ses_suppression_window_too_large');
        return {
          events,
          updatedState: { accountId, region, enrolledAt: until, through: until, seen: [] }
        };
      }
      return {
        events,
        updatedState: {
          accountId,
          region,
          enrolledAt,
          through: checkpoint,
          seen: recent,
          scan: nextToken ? { until, token: nextToken, visited: [...visited] } : undefined
        }
      };
    }
  })
  .routingMatchers(async ctx => {
    const region = ctx.config.region.trim();
    return [
      { accountId: await new SesClient({ ...ctx.auth, region }).getCallerAccountId(), region }
    ];
  })
  .build();

export const suppressedAddressObserved = SlateTrigger.create(spec, {
  key: 'suppressed_address_observed',
  name: 'Suppressed Address Observed',
  description:
    'Triggers for a recently dated account-level suppression entry reported by Amazon SES.'
})
  .triggerGroup(suppressionEvents)
  .input(eventSchema)
  .output(eventSchema)
  .eventAttributes(['accountId', 'region', 'reason'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ctx => ({
    type: 'suppressed_address.observed',
    id: eventId(ctx.input),
    output: ctx.input
  }))
  .build();
