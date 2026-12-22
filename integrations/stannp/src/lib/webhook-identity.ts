import { createHash } from 'node:crypto';
import { z } from 'zod';

export const signingSecret = z
  .string()
  .min(24)
  .max(256)
  .regex(/^\S+$/)
  .describe('Unique random secret for this Stannp webhook. Do not reuse it for another hook.');
export const webhookSecretDigest = z.string().regex(/^[a-f0-9]{64}$/);

export const secretDigest = (secret: string) =>
  createHash('sha256').update(secret).digest('hex');
export const webhookMatcher = (digest: string) => ({ endpoint: digest });
