import { createApiServiceError, SlateTool } from 'slates';
import { z } from 'zod';
import {
  getBlockAttachments,
  getCommentAttachments,
  getPropertyAttachments,
  type NotionAttachment
} from '../lib/attachments';
import { NotionClient } from '../lib/client';
import { readFileInput } from '../lib/file-input';
import { requireNotionPageId } from '../lib/id';
import { spec } from '../spec';

let MAX_DISPLAY_NAME_LENGTH = 100;

let shortenFileName = (fileName: string) => {
  if (fileName.length <= MAX_DISPLAY_NAME_LENGTH) return fileName;
  let extension = /\.[a-z0-9]{1,10}$/i.exec(fileName)?.[0] ?? '';
  return fileName.slice(0, MAX_DISPLAY_NAME_LENGTH - extension.length) + extension;
};

let getBlockType = (contentType: string) => {
  let family = contentType.split('/')[0]!;
  if (['image', 'video', 'audio'].includes(family)) return family;
  return contentType === 'application/pdf' ? 'pdf' : 'file';
};

let requireFilesProperty = (page: any, propertyName: string) => {
  let property = page.properties?.[propertyName];
  if (property?.type === 'files') {
    if (property.files.some((file: any) => file.name?.length > MAX_DISPLAY_NAME_LENGTH)) {
      throw createApiServiceError(
        `"${propertyName}" already has a file whose name is over ${MAX_DISPLAY_NAME_LENGTH} characters, so Notion does not allow adding to it. Rename that file in Notion, or use destination "content".`
      );
    }
    return property;
  }

  let available = Object.entries<any>(page.properties ?? {})
    .filter(([, candidate]) => candidate?.type === 'files')
    .map(([name]) => `"${name}"`);
  throw createApiServiceError(
    `"${propertyName}" is not a files property on this page. ${available.length ? `Use one of: ${available.join(', ')}.` : 'This page has no files properties; use destination "content" or "comment".'}`
  );
};

export let addAttachment = SlateTool.create(spec, {
  name: 'Add Attachment',
  key: 'add_attachment',
  description: `Upload a file to a Notion page or database entry, such as a ticket. Add it to the end of the page content, to a "Files & media" property, or as a new comment.`,
  instructions: [
    'Provide the file as contentBase64 with a fileName, or as a public fileUrl.',
    'For **property**, provide propertyName. Files already in the property are kept.'
  ],
  constraints: [
    'Files can be up to 20 MB. Notion workspaces on the free plan allow up to 5 MB.',
    'Notion only accepts file types it supports, based on the file extension.'
  ],
  tags: {
    destructive: false,
    readOnly: false
  }
})
  .input(
    z.object({
      pageId: z.string().describe('Notion page ID or page URL'),
      destination: z
        .enum(['content', 'property', 'comment'])
        .default('content')
        .describe('Where to add the file'),
      propertyName: z
        .string()
        .optional()
        .describe('Name of the files property (required for property)'),
      text: z
        .string()
        .optional()
        .describe('Caption for content, or the comment text for comment'),
      fileName: z
        .string()
        .optional()
        .describe(
          'File name including extension. Required with contentBase64; taken from the link when omitted with fileUrl.'
        ),
      contentType: z
        .string()
        .optional()
        .describe('MIME type. Determined from the file extension when omitted.'),
      contentBase64: z
        .string()
        .optional()
        .describe('Base64-encoded file content (use this OR fileUrl)'),
      fileUrl: z
        .string()
        .optional()
        .describe('Direct public HTTPS link to the file to upload (use this OR contentBase64)')
    })
  )
  .output(
    z.object({
      pageId: z.string(),
      fileName: z.string(),
      attachmentId: z.string().optional().describe('ID to pass to Download Attachment'),
      blockId: z.string().optional().describe('ID of the new block, for content'),
      commentId: z.string().optional().describe('ID of the new comment, for comment')
    })
  )
  .handleInvocation(async ctx => {
    let client = new NotionClient({ token: ctx.auth.token });
    let { destination, propertyName, text } = ctx.input;
    let pageId = requireNotionPageId(ctx.input.pageId);

    if ((destination === 'property') !== (propertyName !== undefined)) {
      throw createApiServiceError(
        'Provide propertyName when destination is "property", and only then.'
      );
    }
    if (destination === 'property' && text !== undefined) {
      throw createApiServiceError('text cannot be used when destination is "property".');
    }
    if (propertyName !== undefined) {
      requireFilesProperty(await client.getPage(pageId), propertyName);
    }

    let file = await readFileInput(ctx.input);
    let fileName = shortenFileName(file.fileName);
    let upload = await client.uploadFile({ ...file, fileName });
    let uploaded = {
      type: 'file_upload',
      file_upload: { id: upload.id },
      name: fileName
    };
    let richText = text ? [{ type: 'text', text: { content: text } }] : [];

    let attachment: NotionAttachment | undefined;
    let blockId: string | undefined;
    let commentId: string | undefined;

    if (propertyName !== undefined) {
      let { files } = requireFilesProperty(await client.getPage(pageId), propertyName);
      let page = await client.updatePage(pageId, {
        properties: { [propertyName]: { files: [...files, uploaded] } }
      });
      attachment = getPropertyAttachments(page)
        .filter(candidate => candidate.propertyName === propertyName)
        .at(-1);
    } else if (destination === 'comment') {
      let comment = await client.createComment({
        parentPageId: pageId,
        richText,
        fileUploadIds: [upload.id]
      });
      commentId = comment.id;
      attachment = getCommentAttachments(comment)[0];
    } else {
      let type = getBlockType(upload.contentType);
      let { name, ...unnamed } = uploaded;
      let result = await client.appendBlockChildren(pageId, [
        { type, [type]: { ...(type === 'file' ? uploaded : unnamed), caption: richText } }
      ]);
      let block = result.results[0];
      blockId = block?.id;
      attachment = getBlockAttachments(block)[0];
    }

    return {
      output: { pageId, fileName, attachmentId: attachment?.attachmentId, blockId, commentId },
      message: `Added **${fileName}** to ${propertyName !== undefined ? `the **${propertyName}** property` : destination === 'comment' ? 'a new comment' : 'the page'}.`
    };
  })
  .build();
