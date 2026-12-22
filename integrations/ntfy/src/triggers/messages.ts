import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  seenEntryKey,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const overlapSeconds = 120;
const selectionSchema = z.object({
  topic: z
    .string()
    .regex(/^[-_A-Za-z0-9]{1,64}$/)
    .describe('Topic to watch, for example "alerts".')
});
const messageSchema = z.object({
  messageId: z.string().min(1),
  sequenceId: z.string().optional(),
  time: z.number(),
  topic: z.string(),
  title: z.string().optional(),
  message: z.string().optional(),
  priority: z.number().optional(),
  tags: z.array(z.string()).optional(),
  clickUrl: z.string().optional(),
  attachment: z
    .object({
      name: z.string(),
      url: z.string(),
      type: z.string().nullish(),
      size: z.number().nullish()
    })
    .optional()
});
const stateSchema = z.object({
  target: z.string(),
  through: z.number().int().nonnegative(),
  seen: z.array(z.tuple([z.string(), z.number()]))
});

export let messageEvents = triggerGroup(spec, {
  key: 'message_events',
  name: 'Topic Messages',
  eventSchema: messageSchema,
  selectionSchema
})
  .routingMatchers(async ctx => [{ server: seenEntryKey(ctx.config.serverUrl) }])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      let { topic } = parseWithServiceError(
        selectionSchema,
        ctx.input.selection ?? {},
        'Select an ntfy topic to watch.'
      );
      let state =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'The saved ntfy checkpoint is invalid.'
            );
      let target = seenEntryKey(JSON.stringify([ctx.config.serverUrl, topic]));
      if (state && state.target !== target)
        throw createApiServiceError(
          'The ntfy server or topic does not match the saved checkpoint.'
        );
      let through = Math.floor(Date.now() / 1000);
      let since = (state?.through ?? through) - overlapSeconds;
      let client = new Client({ serverUrl: ctx.config.serverUrl, auth: ctx.auth });
      let response = await client.pollMessages({ topic, since: String(since) });
      if (response.truncated) ctx.warn('ntfy_messages_truncated');
      let seen = new Map(state?.seen);
      let events: { payload: z.infer<typeof messageSchema>; idempotencyKey: string }[] = [];
      for (let message of response.messages) {
        if (seen.has(message.messageId)) continue;
        seen.set(message.messageId, message.time);
        if (state)
          events.push({
            idempotencyKey: message.messageId,
            payload: messageSchema.parse(message)
          });
      }
      return {
        events,
        updatedState: {
          target,
          through,
          seen: [...seen].filter(([, time]) => time >= through - overlapSeconds)
        }
      };
    }
  })
  .build();

export let messagePublished = SlateTrigger.create(spec, {
  key: 'message_published',
  name: 'New Topic Message',
  description: 'A new message was published to the selected topic.'
})
  .triggerGroup(messageEvents)
  .input(messageSchema)
  .output(messageSchema)
  .eventAttributes(['messageId', 'topic', 'priority'])
  .matches(payload => messageSchema.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: 'message.published',
    id: input.messageId,
    output: input
  }))
  .build();
