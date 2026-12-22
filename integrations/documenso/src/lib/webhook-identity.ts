import { createHash } from 'node:crypto';
import { z } from 'zod';

export const documensoWebhookSecret = z
  .string()
  .regex(/^[a-f0-9]{64}$/, 'Use the 64-character webhook secret from event setup.');

export function documensoWebhookMatcher(digest: string) {
  return { documensoWebhook: digest };
}

export function documensoWebhookDigest(secret: string) {
  return createHash('sha256').update('documenso:v1:webhook:').update(secret).digest('hex');
}
