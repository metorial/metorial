import { assertNewPageToken, createApiServiceError, SlateTrigger, triggerGroup } from 'slates';
import { z } from 'zod';
import { HootsuiteClient } from '../lib/client';
import { spec } from '../spec';

const hour = 3_600_000;
const timestamp = z.string().datetime({ offset: true });
const ms = z.number().int().nonnegative().max(8_640_000_000_000_000);
const checkpoint = z.object({
  memberId: z.string().min(1),
  from: ms,
  pending: z
    .object({ until: ms, cursors: z.array(z.string().min(1)).min(1).max(100) })
    .optional()
});
const output = z.object({
  messageId: z.string().min(1),
  state: z.enum(['SENT', 'SEND_FAILED_PERMANENTLY']),
  scheduledSendTime: timestamp,
  socialProfileId: z.string().min(1).optional(),
  postUrl: z.string().optional()
});
type Event = z.infer<typeof output>;
const eventKey = (event: Event) => `${event.messageId}:${event.state}`;
const failure = (message: string) =>
  createApiServiceError(message, { reason: 'hootsuite_publishing_poll' });

export const publishing = triggerGroup(spec, {
  key: 'publishing',
  name: 'Scheduled Message Outcomes',
  eventSchema: output
})
  .routingMatchers(async ctx => [
    { memberId: (await new HootsuiteClient(ctx.auth.token).getMe()).id }
  ])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const client = new HootsuiteClient(ctx.auth.token);
      const { id: memberId } = await client.getMe();
      const now = Date.now();
      if (ctx.input.state === null)
        return { events: [], updatedState: { memberId, from: now } };
      const state = checkpoint.safeParse(ctx.input.state);
      if (!state.success || state.data.memberId !== memberId)
        throw failure(
          'The scheduled-message checkpoint does not match this Hootsuite member.'
        );
      const { from, pending } = state.data;
      const until = pending?.until ?? Math.min(now - hour, from + hour);
      if (pending && (until <= from || until > from + hour))
        throw failure('The scheduled-message continuation has an invalid time range.');
      if (until <= from) return { events: [] };
      const cursors = new Set(pending?.cursors);
      let cursor = pending?.cursors.at(-1);
      const events = new Map<string, Event>();
      for (let page = 0; page < 4; page++) {
        const result = await client.getMessages({
          startTime: new Date(from).toISOString(),
          endTime: new Date(until).toISOString(),
          limit: 100,
          cursor
        });
        for (const message of result.messages) {
          if (message.state !== 'SENT' && message.state !== 'SEND_FAILED_PERMANENTLY')
            continue;
          if (!message.scheduledSendTime) continue;
          const parsed = output.safeParse({
            messageId: message.id,
            state: message.state,
            scheduledSendTime: message.scheduledSendTime,
            socialProfileId: message.socialProfile?.id,
            postUrl: message.postUrl ?? undefined
          });
          if (!parsed.success)
            throw failure('Hootsuite returned an invalid scheduled message.');
          const at = Date.parse(parsed.data.scheduledSendTime);
          if (at >= from && at < until) events.set(eventKey(parsed.data), parsed.data);
        }
        cursor = result.cursor;
        if (!cursor) break;
        assertNewPageToken(cursors, cursor, () =>
          failure('Hootsuite repeated a scheduled-message cursor.')
        );
        if (cursors.size > 100)
          throw failure('Hootsuite exceeded the scheduled-message pagination limit.');
      }
      return {
        events: [...events].map(([idempotencyKey, payload]) => ({ idempotencyKey, payload })),
        updatedState: cursor
          ? { memberId, from, pending: { until, cursors: [...cursors] } }
          : { memberId, from: until }
      };
    }
  })
  .build();

const outcome = (key: string, name: string, state: Event['state'], type: string) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(publishing)
    .input(output)
    .output(output)
    .eventAttributes(['messageId', 'state', 'socialProfileId'])
    .matches(payload => {
      const event = output.safeParse(payload);
      return event.success && event.data.state === state;
    })
    .map(async ({ input }) => ({ type, id: eventKey(input), output: input }))
    .build();

export const messageSent = outcome(
  'message_sent',
  'Scheduled Message Sent',
  'SENT',
  'message.sent'
);
export const messageFailed = outcome(
  'message_failed',
  'Scheduled Message Permanently Failed',
  'SEND_FAILED_PERMANENTLY',
  'message.failed'
);
