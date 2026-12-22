import { createHash } from 'node:crypto';
import { z } from 'zod';

export const routingKey = z.string().regex(/^[a-f0-9]{64}$/);
export const credentialProofSchema = z
  .string()
  .trim()
  .regex(/^sha256:[a-f0-9]{64}$/);

export const routingDigest = (key: string) =>
  createHash('sha256').update(`clearout-webhook:${key}`).digest('hex');

export const credentialProofPrefix = (digest: string) =>
  `clearout-webhook-credential-v1:${digest}:`;

export const credentialProof = (digest: string, token: string) =>
  `sha256:${createHash('sha256').update(credentialProofPrefix(digest)).update(token).digest('hex')}`;

export const webhookMatcher = (digest: string, proof: string) => ({
  webhookRoutingDigest: digest,
  webhookCredentialProof: proof
});
