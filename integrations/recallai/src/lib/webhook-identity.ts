import { createHash } from 'node:crypto';
import { z } from 'zod';

export const verificationSecretSchema = z
  .string()
  .max(256)
  .regex(/^whsec_[A-Za-z0-9+/]+={0,2}$/)
  .refine(secret => {
    const encoded = secret.slice(6).replace(/=+$/, '');
    const key = Buffer.from(encoded, 'base64');
    return key.length >= 16 && key.toString('base64').replace(/=+$/, '') === encoded;
  })
  .describe('Recall.ai workspace verification secret or legacy endpoint signing secret.');

export const verificationKey = (secret: string) => Buffer.from(secret.slice(6), 'base64');
export const verificationDigest = (secret: string) =>
  createHash('sha256').update(verificationKey(secret)).digest('hex');
export const recallWebhookMatcher = (digest: string) => ({ verificationSecretDigest: digest });
