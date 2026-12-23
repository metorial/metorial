import { SlateTool } from 'slates';
import { z } from 'zod';
import {
  attachmentSummarySchema,
  getAttachment,
  getLinkRefreshTime,
  toAttachmentSummary
} from '../lib/attachments';
import { NotionClient } from '../lib/client';
import { spec } from '../spec';

export let downloadAttachment = SlateTool.create(spec, {
  name: 'Download Attachment',
  key: 'download_attachment',
  description: `Download a file from a Notion page, database entry, or comment. Get attachment IDs from **List Attachments** or **List Comments**.
Files hosted outside Notion are not downloaded; their link is returned as externalUrl.`,
  tags: {
    destructive: false,
    readOnly: true
  }
})
  .input(
    z.object({
      attachmentId: z
        .string()
        .describe('The attachmentId returned by List Attachments or List Comments')
    })
  )
  .output(attachmentSummarySchema)
  .handleInvocation(async ctx => {
    let client = new NotionClient({ token: ctx.auth.token });
    let attachment = await getAttachment(client, ctx.input.attachmentId);

    if (attachment.isExternal) {
      return {
        output: toAttachmentSummary(attachment),
        message: `**${attachment.name}** is hosted outside Notion. Open it at ${attachment.url}`
      };
    }

    await ctx.addAttachment({
      type: 'url',
      url: attachment.url,
      refreshReference: { attachmentId: attachment.attachmentId },
      refreshAt: getLinkRefreshTime(attachment)
    });

    return {
      output: toAttachmentSummary(attachment),
      message: `Prepared **${attachment.name}** for download.`
    };
  })
  .build();
