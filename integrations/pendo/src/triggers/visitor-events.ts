import { createHash } from 'node:crypto';
import { parseWithServiceError, SlateTrigger, triggerGroup } from 'slates';
import { z } from 'zod';
import { PendoClient } from '../lib/client';
import { pendoServiceError } from '../lib/errors';
import { spec } from '../spec';

let timestamp = z.int().positive().max(8_640_000_000_000_000);
let pollState = z.object({
  scope: z.string(),
  through: timestamp,
  candidate: timestamp.optional()
});
let limit = 1000;
let hour = 60 * 60_000;
let recentVisitors = (through: number) => {
  // An earlier date keeps the provider-side last-updated filter inclusive of this window.
  let date = new Date(through - 24 * hour);
  return {
    visitors: {
      since: `date(${date.getUTCFullYear()},${date.getUTCMonth() + 1},${date.getUTCDate()})`
    }
  };
};
let page = z.object({
  results: z
    .array(z.object({ visitorId: z.string().min(1), firstSeenAt: timestamp }))
    .max(limit + 1)
});
let output = z.object({
  visitorId: z.string().min(1),
  firstSeenAt: z.iso.datetime()
});
let event = output.extend({ kind: z.literal('visitor.first_seen') });
let scopeFor = (region: string, token: string) =>
  `${region}:${createHash('sha256').update(token).digest('hex')}`;
let eventId = (value: z.infer<typeof output>) =>
  JSON.stringify([value.visitorId, value.firstSeenAt]);

export let visitorEvents = triggerGroup(spec, {
  key: 'visitor_events',
  name: 'Visitor Events',
  description: 'Watch for visitors whose first captured activity appears in Pendo.',
  eventSchema: event
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      let scope: string = ctx.config.region;
      let client = new PendoClient({ token: ctx.auth.token, region: ctx.config.region });
      let now = Date.now();
      if (ctx.input.state === null) {
        parseWithServiceError(
          z.object({ valid: z.literal(true) }),
          await client.verifyIntegrationKey(),
          'Pendo did not confirm the integration key.'
        );
        return { events: [], updatedState: { scope, through: now } };
      }

      let {
        through,
        candidate,
        scope: savedScope
      } = parseWithServiceError(
        pollState,
        ctx.input.state,
        'Invalid Pendo visitor polling checkpoint.'
      );
      if (
        scope !== savedScope ||
        (candidate !== undefined && (candidate <= through || candidate > through + hour))
      ) {
        throw pendoServiceError(
          'Pendo polling checkpoint does not match the current connection.'
        );
      }

      // Leave processing time for visitor metadata, then scan at most one hour per query.
      let cutoff = now - hour;
      if (cutoff <= through) return { events: [] };
      let end = Math.min(candidate ?? through + hour, cutoff);
      for (let attempt = 0; attempt < 4; attempt++) {
        let { results } = parseWithServiceError(
          page,
          await client.runAggregation([
            { source: recentVisitors(through) },
            { select: { visitorId: 'visitorId', firstSeenAt: 'metadata.auto.firstvisit' } },
            { filter: `firstSeenAt > ${through} && firstSeenAt <= ${end}` },
            { limit: limit + 1 }
          ]),
          'Pendo returned an invalid visitor aggregation page.'
        );
        if (results.length > limit) {
          if (end === through + 1) {
            throw pendoServiceError(
              'Too many Pendo visitors share the same first-activity millisecond.'
            );
          }
          // A limited result is not a full window. Retry a smaller prefix without checkpointing it.
          end = through + Math.floor((end - through) / 2);
          continue;
        }

        let ids = new Set<string>();
        let events = results.map(row => {
          if (row.firstSeenAt <= through || row.firstSeenAt > end || ids.has(row.visitorId)) {
            throw pendoServiceError(
              'Pendo returned duplicate or out-of-window visitor activity.'
            );
          }
          ids.add(row.visitorId);
          let payload = {
            kind: 'visitor.first_seen' as const,
            visitorId: row.visitorId,
            firstSeenAt: new Date(row.firstSeenAt).toISOString()
          };
          return { payload, idempotencyKey: eventId(payload) };
        });
        return { events, updatedState: { scope, through: end } };
      }
      return { events: [], updatedState: { scope, through, candidate: end } };
    }
  })
  .routingMatchers(async ctx => [{ scope: scopeFor(ctx.config.region, ctx.auth.token) }])
  .build();

export let visitorFirstSeen = SlateTrigger.create(spec, {
  key: 'visitor_first_seen',
  name: 'Visitor First Seen',
  description: 'Pendo captured activity for a visitor for the first time.'
})
  .triggerGroup(visitorEvents)
  .input(event)
  .output(output)
  .eventAttributes(['visitorId'])
  .matches(value => event.safeParse(value).success)
  .map(async ({ input: { kind, ...value } }) => ({
    type: kind,
    id: eventId(value),
    output: value
  }))
  .build();
