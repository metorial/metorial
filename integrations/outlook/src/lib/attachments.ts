import { downloadPublicFile } from '@slates/public-download';
import { createApiServiceError } from 'slates';
import { z } from 'zod';
import type { AttachmentFile, Client } from './client';
import type { Attachment } from './types';

let MAX_FILE_BYTES = 150 * 1024 * 1024;
let MAX_INLINE_REQUEST_CHARS = 4_000_000;

export let attachmentInputSchema = z.object({
  name: z.string().min(1).describe('File name including extension'),
  contentType: z
    .string()
    .optional()
    .describe('MIME type of the attachment (e.g., "application/pdf")'),
  contentBytes: z
    .string()
    .optional()
    .describe('Base64-encoded file content (use this OR fileUrl)'),
  fileUrl: z
    .string()
    .optional()
    .describe('Direct public HTTPS link to the file to attach (use this OR contentBytes)')
});

export let attachmentSummarySchema = z.object({
  attachmentId: z.string().describe('ID to pass to Download Attachment'),
  name: z.string().optional(),
  contentType: z.string().optional(),
  size: z.number().optional().describe('Approximate size in bytes'),
  isInline: z.boolean().optional().describe('Whether it is shown inside the email body'),
  attachmentType: z
    .enum(['file', 'item', 'reference'])
    .describe(
      'file, item (an attached email, event, or contact), or reference (a link to a cloud file, which cannot be downloaded here)'
    )
});

export let getAttachmentType = (attachment: Attachment) => {
  let type = attachment['@odata.type'];
  if (type === '#microsoft.graph.itemAttachment') return 'item';
  if (type === '#microsoft.graph.referenceAttachment') return 'reference';
  return 'file';
};

export let toAttachmentSummary = (
  attachment: Attachment
): z.infer<typeof attachmentSummarySchema> => ({
  attachmentId: attachment.id ?? '',
  name: attachment.name ?? undefined,
  contentType: attachment.contentType ?? undefined,
  size: attachment.size,
  isInline: attachment.isInline,
  attachmentType: getAttachmentType(attachment)
});

let decodeBase64 = (value: string, name: string) => {
  let compact = value.replace(/\s+/g, '');
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(compact) || compact.replace(/=+$/, '').length % 4 === 1) {
    throw createApiServiceError(
      `contentBytes for "${name}" must be plain base64, without a data: prefix.`
    );
  }
  return Buffer.from(compact, 'base64');
};

export let readAttachmentFile = async (
  input: z.infer<typeof attachmentInputSchema>
): Promise<AttachmentFile> => {
  let { name, contentType, contentBytes, fileUrl } = input;
  if ((contentBytes === undefined) === (fileUrl === undefined)) {
    throw createApiServiceError(`Provide either contentBytes or fileUrl for "${name}".`);
  }

  if (fileUrl !== undefined) {
    let file = await downloadPublicFile(fileUrl, {
      maxBytes: MAX_FILE_BYTES,
      timeoutMs: 120_000
    }).catch(() => {
      throw createApiServiceError(
        `Could not download "${name}". fileUrl must be a direct public HTTPS link that needs no sign-in or redirect, to a file of at most 150 MB.`
      );
    });
    return { name, contentType: contentType ?? file.mimeType, bytes: file.buffer };
  }

  let bytes = decodeBase64(contentBytes!, name);
  if (bytes.length > MAX_FILE_BYTES) {
    throw createApiServiceError(`"${name}" is larger than the 150 MB attachment limit.`);
  }
  return { name, contentType, bytes };
};

export let readAttachmentFiles = async (
  inputs: z.infer<typeof attachmentInputSchema>[] = []
) => {
  let files: AttachmentFile[] = [];
  let total = 0;
  for (let input of inputs) {
    let file = await readAttachmentFile(input);
    total += file.bytes.length;
    if (total > MAX_FILE_BYTES) {
      throw createApiServiceError('The attachments are larger than 150 MB in total.');
    }
    files.push(file);
  }
  return files;
};

export let fitsInlineSend = (body: string, files: AttachmentFile[]) =>
  files.length === 0 ||
  files.reduce(
    (total, file) => total + Math.ceil(file.bytes.length / 3) * 4,
    Buffer.byteLength(body)
  ) < MAX_INLINE_REQUEST_CHARS;

export let discardDraftOnFailure = async <T>(
  client: Client,
  draftId: string,
  run: () => Promise<T>
) => {
  try {
    return await run();
  } catch (error) {
    await client.deleteMessage(draftId).catch(() => undefined);
    throw error;
  }
};

export let createDraftWithFiles = async (
  client: Client,
  message: Parameters<Client['createDraft']>[0],
  files: AttachmentFile[]
) => {
  let draft = await client.createDraft(message);
  await discardDraftOnFailure(client, draft.id, async () => {
    for (let file of files) await client.attachFile(draft.id, file);
  });
  return draft;
};
