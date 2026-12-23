import { SlateTool } from 'slates';
import { z } from 'zod';
import { attachmentSummarySchema, toAttachmentSummary } from '../lib/attachments';
import { Client } from '../lib/client';
import { spec } from '../spec';

export let listAttachments = SlateTool.create(spec, {
  name: 'List Attachments',
  key: 'list_attachments',
  description: `List the attachments on an email message, including inline images. Returns each attachment's ID, name, type, and size. Use **Download Attachment** to get a file.`,
  tags: {
    destructive: false,
    readOnly: true
  }
})
  .input(
    z.object({
      messageId: z.string().describe('The ID of the message whose attachments to list')
    })
  )
  .output(
    z.object({
      attachments: z.array(attachmentSummarySchema)
    })
  )
  .handleInvocation(async ctx => {
    let client = new Client({ token: ctx.auth.token });
    let result = await client.listAttachments(ctx.input.messageId);
    let attachments = result.value.map(toAttachmentSummary);

    return {
      output: { attachments },
      message: `Found **${attachments.length}** attachment${attachments.length === 1 ? '' : 's'}.`
    };
  })
  .build();
