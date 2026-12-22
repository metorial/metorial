import { createHash } from 'node:crypto';
import { z } from 'zod';

export const signingSecretSchema = z.string().regex(/^[a-f0-9]{32}$/);

export const webhookSecretDigest = (secret: string) =>
  createHash('sha256').update(secret).digest('hex');

export const meetingWebhookMatcher = (accountEmail: string, signingSecretDigest: string) => ({
  accountEmail: accountEmail.toLowerCase(),
  signingSecretDigest
});
