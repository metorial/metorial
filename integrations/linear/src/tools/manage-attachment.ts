import { SlateTool } from 'slates';
import { z } from 'zod';
import { attachmentRowSchema, mapAttachmentRow } from '../lib/attachment-row';
import { LinearClient } from '../lib/client';
import { clientIdInput } from '../lib/client-id';
import { linearServiceError } from '../lib/errors';
import { spec } from '../spec';

export let linkAttachmentTool = SlateTool.create(spec, {
  name: 'Link Attachment',
  key: 'link_attachment',
  description: `Links a URL to a Linear issue, for example a pull request, a design, or a page of your own app. An issue holds each URL once: linking the same URL again updates its title, subtitle, icon, and metadata.`,
  tags: {
    destructive: false,
    readOnly: false
  }
})
  .input(
    z.object({
      id: clientIdInput(
        'attachment',
        '; a URL already linked to the issue updates that attachment instead'
      ),
      issueId: z.string().describe('Issue ID (UUID or identifier like ENG-123)'),
      url: z.string().describe('URL to link'),
      title: z.string().describe('Title shown on the issue'),
      subtitle: z.string().optional().describe('Text below the title'),
      iconUrl: z.string().optional().describe('URL of a small PNG or JPG icon'),
      metadata: z
        .record(z.string(), z.unknown())
        .optional()
        .describe('Data of your own to keep with the link; replaces earlier metadata')
    })
  )
  .output(attachmentRowSchema)
  .handleInvocation(async ctx => {
    let client = new LinearClient(ctx.auth.token);
    let { id, issueId, url, title, subtitle, iconUrl, metadata } = ctx.input;

    let result = await client.createAttachment({
      id,
      issueId,
      url,
      title,
      subtitle,
      iconUrl,
      metadata
    });

    if (!result.success) {
      throw linearServiceError('Failed to link attachment');
    }

    let output = mapAttachmentRow(result.attachment);
    return {
      output,
      message: `Linked **${output.title}** to issue **${result.attachment.issue.identifier}**`
    };
  })
  .build();
