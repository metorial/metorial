import { SlateTool } from 'slates';
import { z } from 'zod';
import {
  attachmentInputSchema,
  createDraftWithFiles,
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

export let createDraft = SlateTool.create(spec, {
  name: 'Create Draft',
  key: 'create_draft',
  description: `Create a draft email message in the Drafts folder. The draft can later be sent using the **Manage Email** tool or edited further. Supports file attachments. Useful for composing messages that need review before sending.`,
  tags: {
    destructive: false,
    readOnly: false
  }
})
  .input(
    z.object({
      subject: z.string().optional().describe('Subject line of the draft'),
      bodyContent: z.string().optional().describe('Body content of the draft'),
      bodyContentType: z
        .enum(['text', 'html'])
        .default('html')
        .describe('Content type of the body'),
      toRecipients: z.array(recipientSchema).optional().describe('Primary recipients'),
      ccRecipients: z.array(recipientSchema).optional().describe('CC recipients'),
      bccRecipients: z.array(recipientSchema).optional().describe('BCC recipients'),
      importance: z.enum(['low', 'normal', 'high']).optional().describe('Importance level'),
      attachments: z
        .array(attachmentInputSchema)
        .optional()
        .describe('Files to attach to the draft')
    })
  )
  .output(
    z.object({
      messageId: z.string().describe('ID of the created draft'),
      webLink: z.string().optional().describe('Web link to open the draft in Outlook')
    })
  )
  .handleInvocation(async ctx => {
    let client = new Client({ token: ctx.auth.token });

    let files = await readAttachmentFiles(ctx.input.attachments);
    let draft = await createDraftWithFiles(
      client,
      {
        subject: ctx.input.subject,
        body: ctx.input.bodyContent
          ? {
              contentType: ctx.input.bodyContentType,
              content: ctx.input.bodyContent
            }
          : undefined,
        toRecipients: ctx.input.toRecipients,
        ccRecipients: ctx.input.ccRecipients,
        bccRecipients: ctx.input.bccRecipients,
        importance: ctx.input.importance
      },
      files
    );

    return {
      output: {
        messageId: draft.id,
        webLink: draft.webLink
      },
      message: `Draft **"${ctx.input.subject || '(no subject)'}"** created${files.length ? ` with ${files.length} attachment${files.length === 1 ? '' : 's'}` : ''}.`
    };
  })
  .build();
