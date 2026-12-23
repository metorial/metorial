import { createApiServiceError, SlateTool } from 'slates';
import { z } from 'zod';
import {
  attachmentInputSchema,
  createDraftWithFiles,
  discardDraftOnFailure,
  fitsInlineSend,
  readAttachmentFiles
} from '../lib/attachments';
import { Client } from '../lib/client';
import { spec } from '../spec';

let recipientSchema = z.object({
  emailAddress: z.object({
    name: z.string().optional().describe('Display name of the recipient'),
    address: z.string().describe('Email address of the recipient')
  })
});

export let sendMessage = SlateTool.create(spec, {
  name: 'Send Email',
  key: 'send_message',
  description: `Send an email message from the authenticated user's mailbox. Supports recipients (to, cc, bcc), HTML or plain text body, importance level, reply-to addresses, and file attachments. The message is saved to Sent Items by default.`,
  tags: {
    destructive: false,
    readOnly: false
  }
})
  .input(
    z.object({
      subject: z.string().describe('Subject line of the email'),
      bodyContent: z.string().describe('Body content of the email'),
      bodyContentType: z
        .enum(['text', 'html'])
        .default('html')
        .describe('Content type of the body'),
      toRecipients: z.array(recipientSchema).min(1).describe('Primary recipients'),
      ccRecipients: z.array(recipientSchema).optional().describe('CC recipients'),
      bccRecipients: z.array(recipientSchema).optional().describe('BCC recipients'),
      replyTo: z.array(recipientSchema).optional().describe('Reply-to addresses'),
      importance: z.enum(['low', 'normal', 'high']).optional().describe('Importance level'),
      attachments: z.array(attachmentInputSchema).optional().describe('File attachments'),
      saveToSentItems: z
        .boolean()
        .optional()
        .describe(
          'Whether to save the message to Sent Items. Defaults to true. Emails with about 3 MB or more of attachments are always saved.'
        )
    })
  )
  .output(
    z.object({
      sent: z.boolean().describe('Whether the email was sent successfully')
    })
  )
  .handleInvocation(async ctx => {
    let client = new Client({ token: ctx.auth.token });

    let files = await readAttachmentFiles(ctx.input.attachments);
    let message = {
      subject: ctx.input.subject,
      body: {
        contentType: ctx.input.bodyContentType,
        content: ctx.input.bodyContent
      },
      toRecipients: ctx.input.toRecipients,
      ccRecipients: ctx.input.ccRecipients,
      bccRecipients: ctx.input.bccRecipients,
      replyTo: ctx.input.replyTo,
      importance: ctx.input.importance
    };

    if (fitsInlineSend(ctx.input.bodyContent, files)) {
      await client.sendMessage({
        ...message,
        attachments: files,
        saveToSentItems: ctx.input.saveToSentItems
      });
    } else {
      if (ctx.input.saveToSentItems === false) {
        throw createApiServiceError(
          'Emails with about 3 MB or more of attachments are always saved to Sent Items. Remove saveToSentItems or send smaller files.'
        );
      }
      let draft = await createDraftWithFiles(client, message, files);
      await discardDraftOnFailure(client, draft.id, () => client.sendDraft(draft.id));
    }

    let toAddresses = ctx.input.toRecipients.map(r => r.emailAddress.address).join(', ');

    return {
      output: { sent: true },
      message: `Email **"${ctx.input.subject}"** sent to ${toAddresses}.`
    };
  })
  .build();
