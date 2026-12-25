import { SlateTool } from 'slates';
import { z } from 'zod';
import { LinearClient } from '../lib/client';
import { clientIdInput } from '../lib/client-id';
import { linearServiceError } from '../lib/errors';
import { spec } from '../spec';

let attachmentOutputSchema = z.object({
  attachmentId: z.string().describe('Attachment ID'),
  issueId: z.string().describe('ID of the issue it belongs to'),
  issueIdentifier: z.string().describe('Identifier of that issue, like ENG-123'),
  url: z.string().describe('Linked URL'),
  title: z.string(),
  subtitle: z.string().nullable(),
  sourceType: z
    .string()
    .nullable()
    .describe('Where the link comes from, such as github, slack or oauthClient'),
  metadata: z.record(z.string(), z.unknown()).describe('Details supplied by the source'),
  creatorId: z.string().nullable().describe('User ID of who added it'),
  creatorName: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string()
});

let mapAttachmentToOutput = (attachment: any): z.infer<typeof attachmentOutputSchema> => ({
  attachmentId: attachment.id,
  issueId: attachment.issue.id,
  issueIdentifier: attachment.issue.identifier,
  url: attachment.url,
  title: attachment.title,
  subtitle: attachment.subtitle || null,
  sourceType: attachment.sourceType || null,
  metadata: attachment.metadata ?? {},
  creatorId: attachment.creator?.id || null,
  creatorName: attachment.creator?.displayName || attachment.creator?.name || null,
  createdAt: attachment.createdAt,
  updatedAt: attachment.updatedAt
});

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
  .output(attachmentOutputSchema)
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

    let output = mapAttachmentToOutput(result.attachment);
    return {
      output,
      message: `Linked **${output.title}** to issue **${output.issueIdentifier}**`
    };
  })
  .build();

export let listAttachmentsTool = SlateTool.create(spec, {
  name: 'List Attachments',
  key: 'list_attachments',
  description: `Lists the links attached to a Linear issue, newest first, such as pull requests, designs, and support tickets.`,
  tags: {
    readOnly: true
  }
})
  .input(
    z.object({
      issueId: z.string().describe('Issue ID (UUID or identifier like ENG-123)'),
      first: z
        .number()
        .optional()
        .describe('Number of attachments to return (default: 50, max: 250)'),
      after: z.string().optional().describe('Pagination cursor')
    })
  )
  .output(
    z.object({
      attachments: z.array(attachmentOutputSchema),
      hasNextPage: z.boolean(),
      nextCursor: z.string().nullable()
    })
  )
  .handleInvocation(async ctx => {
    let client = new LinearClient(ctx.auth.token);
    let result = await client.listAttachments(ctx.input.issueId, {
      first: ctx.input.first,
      after: ctx.input.after
    });

    let attachments = (result.nodes || []).map(mapAttachmentToOutput);

    return {
      output: {
        attachments,
        hasNextPage: result.pageInfo?.hasNextPage || false,
        nextCursor: result.pageInfo?.endCursor || null
      },
      message: `Found **${attachments.length}** attachments`
    };
  })
  .build();
