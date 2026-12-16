import { downloadPublicFile } from '@slates/public-download';
import { createApiServiceError } from 'slates';
import { httpsUrl, privacy } from './validation';

const limit = 64 * 1024 * 1024;
export async function documentContent(
  url: string,
  secrets: string[],
  maximumBytes = limit
): Promise<{ content: Buffer; mimeType: string }> {
  const source = httpsUrl(url);
  const { buffer: bytes, mimeType: nativeMime } = await downloadPublicFile(source.href, {
    maxBytes: maximumBytes
  }).catch(() => {
    throw createApiServiceError(
      'The document could not be downloaded safely within the 64 MiB limit. Retrieve the exact submission again for its current document link.',
      { parent: {} }
    );
  });
  if (!bytes.length)
    throw createApiServiceError('The document download was empty.', { parent: {} });
  if (privacy(bytes.toString('utf8'), secrets) !== bytes.toString('utf8'))
    throw createApiServiceError(
      'The document contains authentication data and cannot be delivered.',
      { parent: {} }
    );

  if (
    nativeMime &&
    ['text/html', 'application/xhtml+xml'].includes(nativeMime.toLowerCase())
  ) {
    const preview = bytes.subarray(0, 64 * 1024).toString('utf8');
    if (
      /<form\b/i.test(preview) &&
      /<input\b[^>]*\btype\s*=\s*(?:"password"|'password'|password(?:\s|>|\/))/i.test(
        preview
      ) &&
      /\b(?:sign[ -]?in|log[ -]?in)\b/i.test(preview)
    )
      throw createApiServiceError(
        'The document link returned an interactive login page rather than downloadable content. Retrieve the exact submission again for a supported document link.',
        { parent: {} }
      );
  }
  return {
    content: bytes,
    mimeType:
      nativeMime && /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i.test(nativeMime)
        ? nativeMime
        : 'application/octet-stream'
  };
}
export function filename(name: string): string {
  const cleaned = [...name.replace(/[/\\]/g, '_')]
    .filter(c => c.charCodeAt(0) >= 32 && c.charCodeAt(0) !== 127)
    .join('')
    .trim();
  return cleaned && cleaned !== '.' && cleaned !== '..' ? cleaned.slice(0, 200) : 'document';
}
