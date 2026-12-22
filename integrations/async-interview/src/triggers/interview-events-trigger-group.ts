import {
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

const overlap = 30 * 60_000;
const maxEntries = 10_000;
const timestamp = z.iso.datetime({ offset: true });
const interviewSchema = z.object({
  job: z.string(),
  interview: z.string(),
  datetime: timestamp,
  share_url: z.url()
});
const listRowSchema = z.object({ share_url: z.string().nullish() }).passthrough();
const outputSchema = z.object({
  responseKey: z.string().min(1),
  jobTitle: z.string(),
  interviewTitle: z.string(),
  recordedAt: timestamp
});
const eventSchema = outputSchema.extend({ event: z.literal('interview.response_received') });
const stateSchema = z.object({
  through: z.number().int().nonnegative(),
  seen: z.array(seenEntrySchema).max(maxEntries)
});

export let interviewEvents = triggerGroup(spec, {
  key: 'interview_events',
  name: 'Interview Events',
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      let state =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'The saved Async Interview checkpoint is invalid.'
            );
      let through = Date.now();
      if (state && through <= state.through) return { events: [] };
      let from = (state?.through ?? through) - overlap;
      let interviews = parseWithServiceError(
        z.array(listRowSchema).max(maxEntries),
        await new Client(ctx.auth).listCompletedInterviews(),
        'The Async Interview list was invalid or exceeded the polling limit.'
      );
      let seen = new Map(state?.seen.map(entry => [entry.key, entry]));
      let events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];

      for (let row of interviews) {
        // A row without a share URL does not yet have a documented response identity.
        if (!row.share_url) continue;
        let interview = parseWithServiceError(
          interviewSchema,
          row,
          'Async Interview returned an invalid interview response.'
        );
        let at = Date.parse(interview.datetime);
        if (at < from || at > through) continue;
        // The published list shape has no response ID. Use the unique share URL
        // as identity without publishing or storing the access link itself.
        let key = seenEntryKey(interview.share_url);
        if (seen.has(key)) continue;
        seen.set(key, { key, at });
        if (state)
          events.push({
            payload: {
              event: 'interview.response_received',
              responseKey: key,
              jobTitle: interview.job,
              interviewTitle: interview.interview,
              recordedAt: interview.datetime
            },
            idempotencyKey: key
          });
      }

      return {
        events,
        updatedState: {
          through,
          seen: pruneSeenEntries(seen.values(), { cutoff: through - overlap, maxEntries })
        }
      };
    }
  })
  .routingMatchers(async ctx => [
    { interviewConnection: seenEntryKey(`async-interview:${ctx.auth.token}`) }
  ])
  .build();

export let interviewResponseReceived = SlateTrigger.create(spec, {
  key: 'interview_response_received',
  name: 'Interview Response Received'
})
  .triggerGroup(interviewEvents)
  .input(eventSchema)
  .output(outputSchema)
  .eventAttributes(['responseKey'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input: { event, ...output } }) => ({
    type: event,
    id: output.responseKey,
    output
  }))
  .build();
