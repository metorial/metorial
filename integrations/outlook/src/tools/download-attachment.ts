import { createApiServiceError, SlateTool } from 'slates';
import { z } from 'zod';
import { getAttachmentType, toAttachmentSummary } from '../lib/attachments';
import { Client } from '../lib/client';
import { spec } from '../spec';

let ITEM_CONTENT_TYPES: Record<string, string> = {
  '#microsoft.graph.message': 'message/rfc822',
  '#microsoft.graph.eventMessage': 'message/rfc822',
  '#microsoft.graph.eventMessageRequest': 'message/rfc822',
  '#microsoft.graph.eventMessageResponse': 'message/rfc822',
  '#microsoft.graph.event': 'text/calendar',
  '#microsoft.graph.contact': 'text/vcard'
};

export let downloadAttachment = SlateTool.create(spec, {
  name: 'Download Attachment',
  key: 'download_attachment',
  description: `Download an attachment from an email message. Attached emails, calendar events, and contacts are returned as .eml, .ics, and .vcf content. Get attachment IDs from **List Attachments** or **Get Email**.`,
  constraints: [
    'Links to cloud files (attachmentType "reference") cannot be downloaded with this tool.'
  ],
  tags: {
    destructive: false,
    readOnly: true
  }
})
  .input(
    z.object({
      messageId: z.string().describe('The ID of the message that has the attachment'),
      attachmentId: z.string().describe('The ID of the attachment to download')
    })
  )
  .output(
    z.object({
      attachmentId: z.string(),
      name: z.string().optional(),
      contentType: z.string().optional(),
      size: z.number().optional().describe('Approximate size in bytes')
    })
  )
  .handleInvocation(async ctx => {
    let client = new Client({ token: ctx.auth.token });
    let { messageId, attachmentId } = ctx.input;

    let attachment = await client.getAttachment(messageId, attachmentId);
    let { name, size, contentType } = toAttachmentSummary(attachment);
    if (getAttachmentType(attachment) === 'reference') {
      throw createApiServiceError(
        `"${name}" is a link to a cloud file, not an attached file. Open the email in Outlook to access it.`
      );
    }
    contentType ??= ITEM_CONTENT_TYPES[attachment.item?.['@odata.type'] ?? ''];

    await ctx.addAttachment({
      type: 'url',
      url: client.getAttachmentContentUrl(messageId, attachmentId),
      mimeType: contentType,
      headers: { Authorization: `Bearer ${ctx.auth.token}` }
    });

    return {
      output: { attachmentId, name, contentType, size },
      message: `Prepared **${name ?? 'the attachment'}** for download.`
    };
  })
  .build();
