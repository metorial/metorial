import { createHash } from 'node:crypto';
import { z } from 'zod';

export const projectWebhookKey = z
  .string()
  .regex(/^[A-Za-z0-9._~+/-]{1,250}={0,2}$/, 'Use the Bannerbear V2 Project Webhook Key.');

export function projectWebhookDigest(key: string) {
  return createHash('sha256').update('bannerbear:v2:webhook:').update(key).digest('hex');
}

export function projectApiKeyFingerprint(key: string) {
  return createHash('sha256')
    .update('bannerbear:v2:project-api-key:')
    .update(key)
    .digest('hex');
}
