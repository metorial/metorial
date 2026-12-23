import { downloadPublicFile } from '@slates/public-download';
import { createApiServiceError } from 'slates';
import { getFileNameFromUrl } from './attachments';

let MAX_FILE_BYTES = 20 * 1024 * 1024;

export let readFileInput = async (input: {
  fileName?: string;
  contentType?: string;
  contentBase64?: string;
  fileUrl?: string;
}): Promise<{ fileName: string; contentType?: string; bytes: Buffer }> => {
  let { contentBase64, contentType, fileUrl } = input;
  if ((contentBase64 === undefined) === (fileUrl === undefined)) {
    throw createApiServiceError('Provide either contentBase64 or fileUrl.');
  }

  let fileName = input.fileName ?? getFileNameFromUrl(fileUrl ?? '');
  if (!fileName) {
    throw createApiServiceError('Provide fileName, including its extension.');
  }

  if (fileUrl !== undefined) {
    let file = await downloadPublicFile(fileUrl, {
      maxBytes: MAX_FILE_BYTES,
      timeoutMs: 60_000
    }).catch(() => {
      throw createApiServiceError(
        'Could not download the file. fileUrl must be a direct public HTTPS link that needs no sign-in or redirect, to a file of at most 20 MB.'
      );
    });
    let hasExtension = /\.[a-z0-9]+$/i.test(fileName);
    return {
      fileName,
      contentType: contentType ?? (hasExtension ? undefined : file.mimeType),
      bytes: file.buffer
    };
  }

  let compact = contentBase64!.replace(/\s+/g, '');
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(compact) || compact.replace(/=+$/, '').length % 4 === 1) {
    throw createApiServiceError('contentBase64 must be plain base64, without a data: prefix.');
  }
  let bytes = Buffer.from(compact, 'base64');
  if (bytes.length > MAX_FILE_BYTES) {
    throw createApiServiceError('The file is larger than the 20 MB limit.');
  }
  return { fileName, contentType, bytes };
};
