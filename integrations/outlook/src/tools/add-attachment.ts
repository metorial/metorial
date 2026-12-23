import { createApiServiceError, SlateTool } from 'slates';
import { z } from 'zod';
import { attachmentInputSchema, readAttachmentFile } from '../lib/attachments';
import { Client } from '../lib/client';
import { spec } from '../spec';

export let addAttachment = SlateTool.create(spec, {
  name: 'Add Attachment',
  key: 'add_attachment',
  description: `Attach a file to an existing draft email. Create the draft with **Create Draft**, then send it with the **send** action of **Manage Email**.`,
  constraints: [
    'Files can be up to 150 MB. The mailbox may enforce a lower limit on sending.'
  ],
  tags: {
    destructive: false,
    readOnly: false
  }
})
  .input(
    z.object({
      messageId: z.string().describe('The ID of the draft to attach the file to'),
      ...attachmentInputSchema.shape
    })
  )
  .output(
    z.object({
      messageId: z.string().describe('ID of the draft'),
      attachmentId: z.string().optional().describe('ID of the new attachment'),
      name: z.string(),
      size: z.number().describe('File size in bytes')
    })
  )
  .handleInvocation(async ctx => {
    let client = new Client({ token: ctx.auth.token });
    let { messageId, ...input } = ctx.input;

    let message = await client.getMessage(messageId, { select: ['id', 'isDraft'] });
    if (!message.isDraft) {
      throw createApiServiceError(
        'Files can only be added to a draft. Use Create Draft first, then pass its messageId.'
      );
    }

    let file = await readAttachmentFile(input);
    let attachmentId = await client.attachFile(messageId, file);

    return {
      output: { messageId, attachmentId, name: file.name, size: file.bytes.length },
      message: `Attached **${file.name}** to the draft.`
    };
  })
  .build();
