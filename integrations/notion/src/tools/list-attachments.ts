import { SlateTool } from 'slates';
import { z } from 'zod';
import {
  attachmentSummarySchema,
  listPageAttachments,
  toAttachmentSummary
} from '../lib/attachments';
import { NotionClient } from '../lib/client';
import { requireNotionPageId } from '../lib/id';
import { spec } from '../spec';

export let listAttachments = SlateTool.create(spec, {
  name: 'List Attachments',
  key: 'list_attachments',
  description: `List the files on a Notion page or database entry, such as a ticket. Finds files in "Files & media" properties, in the page content (files, images, PDFs, video, and audio), and in comments on the page.
Use **Download Attachment** to get a file.`,
  constraints: [
    'Files on subpages and in comments on individual blocks are not included. Call this tool with a subpage ID, or List Comments with a block ID, to find them.',
    'Large pages may require many Notion API requests.'
  ],
  tags: {
    destructive: false,
    readOnly: true
  }
})
  .input(
    z.object({
      pageId: z.string().describe('Notion page ID or page URL')
    })
  )
  .output(
    z.object({
      attachments: z.array(attachmentSummarySchema),
      commentsChecked: z
        .boolean()
        .describe('False when the connection is not allowed to read comments on this page')
    })
  )
  .handleInvocation(async ctx => {
    let client = new NotionClient({ token: ctx.auth.token });
    let pageId = requireNotionPageId(ctx.input.pageId);
    let { attachments, commentsChecked } = await listPageAttachments(client, pageId);

    return {
      output: { attachments: attachments.map(toAttachmentSummary), commentsChecked },
      message: `Found **${attachments.length}** file${attachments.length === 1 ? '' : 's'}${commentsChecked ? '' : '. Comments could not be checked because the connection cannot read them'}.`
    };
  })
  .build();
