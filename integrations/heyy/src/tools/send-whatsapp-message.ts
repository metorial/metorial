import { createApiServiceError, SlateTool } from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

export let sendWhatsAppMessageTool = SlateTool.create(spec, {
  name: 'Send WhatsApp Message',
  key: 'send_whatsapp_message',
  description: `Send a WhatsApp message to a contact through a specified channel. Supports text messages, template messages, and media messages (image, video, document, audio).
For **text** messages, provide the body text directly.
For **template** messages, provide a message template ID and optional variables.
For **media** messages, provide the ID of a file already uploaded to Heyy.
Messages can optionally be scheduled for future delivery.`,
  instructions: [
    'Use the List Channels tool to find your WhatsApp channel ID.',
    'For template messages, use the List Message Templates tool to find available templates.',
    'For media messages, upload the file to Heyy first and provide its file ID.'
  ]
})
  .input(
    z.object({
      channelId: z.string().describe('WhatsApp channel ID to send the message through'),
      phoneNumber: z.string().describe('Recipient phone number'),
      type: z
        .enum(['TEXT', 'TEMPLATE', 'IMAGE', 'VIDEO', 'DOCUMENT', 'AUDIO'])
        .describe('Type of message to send'),
      bodyText: z
        .string()
        .max(4096)
        .optional()
        .describe(
          'Message body text (required for TEXT, optional for IMAGE/VIDEO/DOCUMENT, not sent with AUDIO or TEMPLATE)'
        ),
      messageTemplateId: z
        .string()
        .optional()
        .describe('Message template ID (required for TEMPLATE type)'),
      variables: z
        .array(
          z.object({
            name: z.string().describe('Variable name'),
            value: z.string().describe('Variable value')
          })
        )
        .optional()
        .describe('Template variables (for TEMPLATE type)'),
      fileId: z
        .string()
        .optional()
        .describe(
          'File ID for media messages (required for IMAGE, VIDEO, DOCUMENT, AUDIO types). For TEMPLATE, replaces the media in the template header.'
        ),
      scheduledAt: z
        .string()
        .optional()
        .describe('ISO datetime to schedule the message for future delivery')
    })
  )
  .output(
    z.object({
      messageId: z.string().describe('Unique identifier of the sent message'),
      phoneNumber: z.string().describe('Recipient phone number'),
      status: z
        .string()
        .describe(
          'Message delivery status: none, pending, sent, delivered, read, scheduled, deleted, or failed'
        ),
      chatId: z.string().optional().describe('Chat the message was added to'),
      createdAt: z.string().optional().describe('When the message was created')
    })
  )
  .handleInvocation(async ctx => {
    if (ctx.input.type === 'TEXT' && ctx.input.bodyText === undefined) {
      throw createApiServiceError('Provide bodyText when sending a TEXT message.');
    }
    if (ctx.input.type === 'TEMPLATE' && ctx.input.messageTemplateId === undefined) {
      throw createApiServiceError(
        'Provide messageTemplateId when sending a TEMPLATE message.'
      );
    }
    if (
      ['IMAGE', 'VIDEO', 'DOCUMENT', 'AUDIO'].includes(ctx.input.type) &&
      ctx.input.fileId === undefined
    ) {
      throw createApiServiceError(`Provide fileId when sending a ${ctx.input.type} message.`);
    }

    let client = new Client({ token: ctx.auth.token });
    let { channelId, phoneNumber, type, bodyText, fileId, scheduledAt } = ctx.input;
    let chat = { channelId, phoneNumber };
    let result: any;

    if (type === 'TEMPLATE') {
      let templateId = ctx.input.messageTemplateId!;
      let attachments: Array<{ id: string; fileId: string }> | undefined;
      if (fileId !== undefined) {
        let template = await client.getMessageTemplate(templateId);
        let media = template.messageContent?.attachments?.find((attachment: any) =>
          ['image', 'video', 'document'].includes(attachment.type)
        );
        if (!media) {
          throw createApiServiceError(
            'This message template has no media to replace. Remove fileId and try again.'
          );
        }
        attachments = [{ id: media.id, fileId }];
      }
      result = await client.sendTemplateMessage({
        chat,
        messageTemplate: {
          id: templateId,
          variables:
            ctx.input.variables &&
            Object.fromEntries(ctx.input.variables.map(v => [v.name, v.value])),
          attachments
        },
        scheduledAt
      });
    } else {
      result = await client.sendMessage({
        chat,
        body: type === 'AUDIO' ? undefined : bodyText,
        attachments:
          type === 'TEXT' ? undefined : [{ type: type.toLowerCase(), fileId: fileId! }],
        scheduledAt
      });
    }

    return {
      output: {
        messageId: result.id,
        phoneNumber,
        status: result.status ?? 'none',
        chatId: result.chatId ?? undefined,
        createdAt: result.createdAt ?? undefined
      },
      message: `Submitted **${type}** message to **${phoneNumber}** — status: **${result.status}**.`
    };
  })
  .build();
