import { createHash } from 'node:crypto';
import { z } from 'zod';

export const deliveryTokenSchema = z
  .string()
  .regex(/^[a-f0-9]{64}$/)
  .describe('A unique 64-character lowercase hexadecimal token generated for this webhook.');

export const deliveryTokenDigest = (token: string) =>
  createHash('sha256').update(token, 'utf8').digest('hex');
export const tldvWebhookMatcher = (digest: string) => ({ deliveryTokenDigest: digest });
