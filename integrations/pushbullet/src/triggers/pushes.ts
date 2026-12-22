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

const overlapSeconds = 60;
const text = z.string().nullish();
const pushSchema = z.object({
  iden: z.string().min(1),
  active: z.boolean().nullish(),
  created: z.number(),
  modified: z.number(),
  type: text,
  title: text,
  body: text,
  url: text,
  direction: text,
  sender_email: text,
  sender_name: text,
  receiver_email: text,
  source_device_iden: text,
  target_device_iden: text,
  channel_iden: text,
  file_name: text,
  file_type: text,
  file_url: text
});
const pageSchema = z.object({ pushes: z.array(z.unknown()), cursor: text });
const stateSchema = z.object({
  through: z.number().nonnegative(),
  seen: z.array(z.tuple([z.string(), z.number()]))
});
const outputSchema = z.object({
  pushId: z.string(),
  createdAt: z.string(),
  type: text,
  title: text,
  body: text,
  url: text,
  direction: text,
  senderEmail: text,
  senderName: text,
  receiverEmail: text,
  sourceDeviceId: text,
  targetDeviceId: text,
  channelId: text,
  fileName: text,
  fileType: text,
  fileUrl: text
});

export let pushEvents = triggerGroup(spec, {
  key: 'push_events',
  name: 'Push Events',
  eventSchema: pushSchema
})
  .routingMatchers(async ctx => [{ connection: seenEntryKey(ctx.auth.token) }])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      let state =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'The saved Pushbullet checkpoint is invalid.'
            );
      let client = new Client(ctx.auth);
      let from = state ? Math.max(0, state.through - overlapSeconds) : undefined;
      let seen = new Map(state?.seen);
      let through = state?.through ?? 0;
      let events: { payload: z.infer<typeof pushSchema>; idempotencyKey: string }[] = [];
      let cursor: string | undefined;

      for (let page = 1; page <= 20; page++) {
        let response = parseWithServiceError(
          pageSchema,
          await client.listPushes({
            active: true,
            modifiedAfter: from === undefined ? undefined : String(from),
            limit: 500,
            cursor
          }),
          'Pushbullet returned an invalid push list.'
        );
        for (let row of response.pushes) {
          let parsed = pushSchema.safeParse(row);
          if (!parsed.success) {
            ctx.warn('pushbullet_push_skipped');
            continue;
          }
          let push = parsed.data;
          through = Math.max(through, push.modified);
          if (from !== undefined && push.created <= from) continue;
          if (seen.has(push.iden)) continue;
          seen.set(push.iden, push.created);
          if (state && push.active !== false)
            events.push({ idempotencyKey: push.iden, payload: push });
        }
        // The first poll only needs the newest page to set the starting point.
        cursor = state ? (response.cursor ?? undefined) : undefined;
        if (!cursor) break;
      }
      // Newest changes come first; failing here would repeat on every later check.
      if (cursor) ctx.warn('pushbullet_pushes_truncated');
      return {
        events: events.reverse(),
        updatedState: {
          through,
          seen: [...seen].filter(([, created]) => created > through - overlapSeconds)
        }
      };
    }
  })
  .build();

export let pushReceived = SlateTrigger.create(spec, {
  key: 'push_received',
  name: 'New Push',
  description: 'A new note, link, or file push appeared on the account.'
})
  .triggerGroup(pushEvents)
  .input(pushSchema)
  .output(outputSchema)
  .eventAttributes(['pushId', 'type', 'direction'])
  .matches(payload => pushSchema.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: 'push.received',
    id: input.iden,
    output: {
      pushId: input.iden,
      createdAt: new Date(input.created * 1000).toISOString(),
      type: input.type,
      title: input.title,
      body: input.body,
      url: input.url,
      direction: input.direction,
      senderEmail: input.sender_email,
      senderName: input.sender_name,
      receiverEmail: input.receiver_email,
      sourceDeviceId: input.source_device_iden,
      targetDeviceId: input.target_device_iden,
      channelId: input.channel_iden,
      fileName: input.file_name,
      fileType: input.file_type,
      fileUrl: input.file_url
    }
  }))
  .build();
