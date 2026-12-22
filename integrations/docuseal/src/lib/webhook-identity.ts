import { createHash } from 'node:crypto';
import { z } from 'zod';

export const docusealSigningSecret = z
  .string()
  .regex(/^whsec_[!-~]{1,250}$/, 'Use the signing secret from the DocuSeal webhook HMAC tab.');

export function docusealWebhookDigest(secret: string) {
  return createHash('sha256').update('docuseal:webhook:').update(secret).digest('hex');
}

export function docusealWebhookMatcher(digest: string) {
  return { docusealWebhook: digest };
}
