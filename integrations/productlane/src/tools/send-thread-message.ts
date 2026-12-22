import { SlateTool } from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

export let sendThreadMessage = SlateTool.create(spec, {
  name: 'Send Thread Message',
  key: 'send_thread_message',
  description: `Send a reply message in an existing feedback thread. This can be used to respond to customer feedback or continue a conversation within a thread. The channel is chosen from the thread's origin.`
})
  .input(
    z.object({
      threadId: z.string().describe('ID of the thread to reply to'),
      content: z.string().describe('Message content'),
      channelId: z.string().optional().describe('Slack channel ID for Slack thread replies')
    })
  )
  .output(
    z.object({
      messageId: z.string().describe('ID of the sent message'),
      threadId: z.string().describe('ID of the thread'),
      channel: z.string().describe('Channel the message was sent on')
    })
  )
  .handleInvocation(async ctx => {
    let client = new Client({ token: ctx.auth.token });
    let result = await client.sendThreadMessage(ctx.input.threadId, {
      content: ctx.input.content,
      channel_id: ctx.input.channelId
    });

    return {
      output: {
        messageId: result.id,
        threadId: result.thread_id,
        channel: result.channel
      },
      message: `Sent message in thread ${result.thread_id}.`
    };
  })
  .build();
