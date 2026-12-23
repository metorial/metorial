import { createHash } from 'node:crypto';
import { createApiServiceError, getApiErrorStatus } from 'slates';
import { z } from 'zod';
import { getNotionBlockTree } from './block-tree';
import type { NotionClient } from './client';

let FILE_BLOCK_TYPES = ['file', 'image', 'pdf', 'video', 'audio'];
let LINK_LIFETIME_MS = 60 * 60 * 1000;
let LINK_REFRESH_MARGIN_MS = 5 * 60 * 1000;
let UUID = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
let ATTACHMENT_ID_PATTERN = new RegExp(
  `^(?:(block|comment):(${UUID})|property:(${UUID}):(.+)):([0-9a-f]{16})$`
);

export interface NotionAttachment {
  attachmentId: string;
  name: string;
  source: 'property' | 'content' | 'comment';
  propertyName?: string;
  url: string;
  isExternal: boolean;
  expiresAt?: string;
}

export let attachmentSummarySchema = z.object({
  attachmentId: z.string().describe('ID to pass to Download Attachment'),
  name: z.string().describe('File name'),
  source: z
    .enum(['property', 'content', 'comment'])
    .describe('Where the file is: a page property, the page content, or a page comment'),
  propertyName: z.string().optional().describe('Name of the property that holds the file'),
  externalUrl: z
    .string()
    .optional()
    .describe('Link to the file when it is hosted outside Notion')
});

export let toAttachmentSummary = (
  attachment: NotionAttachment
): z.infer<typeof attachmentSummarySchema> => ({
  attachmentId: attachment.attachmentId,
  name: attachment.name,
  source: attachment.source,
  propertyName: attachment.propertyName,
  externalUrl: attachment.isExternal ? attachment.url : undefined
});

export let getFileNameFromUrl = (value: string) => {
  let segment = URL.canParse(value) ? new URL(value).pathname.split('/').pop() : undefined;
  if (!segment) return undefined;
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
};

let toAttachment = (
  value: any,
  owner: string,
  location: Pick<NotionAttachment, 'source' | 'propertyName'>
): NotionAttachment[] => {
  let hostedUrl = value?.file?.url;
  let url = hostedUrl ?? value?.external?.url;
  if (typeof url !== 'string') return [];

  // Notion re-signs hosted links on every read; only the path identifies the file.
  let identity = hostedUrl && URL.canParse(url) ? new URL(url).pathname : url;
  let key = createHash('sha256').update(identity).digest('hex').slice(0, 16);
  return [
    {
      ...location,
      attachmentId: `${owner}:${key}`,
      name: value.name || getFileNameFromUrl(url) || 'file',
      url,
      isExternal: !hostedUrl,
      expiresAt: value.file?.expiry_time
    }
  ];
};

export let getBlockAttachments = (block: any) =>
  FILE_BLOCK_TYPES.includes(block?.type)
    ? toAttachment(block[block.type], `block:${block.id}`, { source: 'content' })
    : [];

export let getPropertyAttachments = (page: any) =>
  Object.entries<any>(page?.properties ?? {}).flatMap(([propertyName, property]) =>
    property?.type === 'files' && Array.isArray(property.files)
      ? property.files.flatMap((file: any) =>
          toAttachment(file, `property:${page.id}:${property.id}`, {
            source: 'property',
            propertyName
          })
        )
      : []
  );

export let getCommentAttachments = (comment: any): NotionAttachment[] =>
  Array.isArray(comment?.attachments)
    ? comment.attachments.flatMap((file: any) =>
        toAttachment(file, `comment:${comment.id}`, { source: 'comment' })
      )
    : [];

let flattenBlocks = (blocks: any[]): any[] =>
  blocks.flatMap(block => [block, ...flattenBlocks(block?.children ?? [])]);

let listPageComments = async (client: NotionClient, pageId: string) => {
  let comments: any[] = [];
  let cursor: string | undefined;
  do {
    let result = await client.listComments(pageId, cursor, 100);
    comments.push(...result.results);
    cursor = result.has_more && result.next_cursor ? result.next_cursor : undefined;
  } while (cursor);
  return comments;
};

export let listPageAttachments = async (client: NotionClient, pageId: string) => {
  let page = await client.getPage(pageId);
  let blocks = await getNotionBlockTree(client, pageId, { includeSubpages: false });

  let comments: any[] | undefined;
  try {
    comments = await listPageComments(client, pageId);
  } catch (error) {
    // Notion answers 403 or 404 when the connection may not read comments.
    let status = getApiErrorStatus(error);
    if (status !== 403 && status !== 404) throw error;
  }

  return {
    attachments: [
      ...getPropertyAttachments(page),
      ...flattenBlocks(blocks).flatMap(getBlockAttachments),
      ...(comments ?? []).flatMap(getCommentAttachments)
    ],
    commentsChecked: comments !== undefined
  };
};

export let getAttachment = async (
  client: NotionClient,
  attachmentId: string
): Promise<NotionAttachment> => {
  let match = ATTACHMENT_ID_PATTERN.exec(attachmentId);
  if (!match) {
    throw createApiServiceError(
      'Invalid attachment ID. Call List Attachments and use an attachmentId it returns.'
    );
  }

  let [, ownerType, ownerId, pageId] = match;
  let candidates = pageId
    ? getPropertyAttachments(await client.getPage(pageId))
    : ownerType === 'block'
      ? getBlockAttachments(await client.getBlock(ownerId!))
      : getCommentAttachments(await client.getComment(ownerId!));

  let attachment = candidates.find(candidate => candidate.attachmentId === attachmentId);
  if (!attachment) {
    throw createApiServiceError(
      'This file is no longer there. Call List Attachments again to see the current files.',
      { reason: 'notion_attachment_not_found' }
    );
  }
  return attachment;
};

export let getLinkRefreshTime = (attachment: NotionAttachment) => {
  let expiresAt = Date.parse(attachment.expiresAt ?? '') || Date.now() + LINK_LIFETIME_MS;
  return new Date(expiresAt - LINK_REFRESH_MARGIN_MS).toISOString();
};
