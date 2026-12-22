import { createHash } from 'node:crypto';
import { z } from 'zod';

export const signingSecret = z
  .string()
  .trim()
  .min(16)
  .max(512)
  .describe(
    'Signing secret from the Lob webhook Details page; do not use the Debugger secret.'
  );

export const environment = z.enum(['test', 'live']);
export const secretDigest = (secret: string) =>
  createHash('sha256').update(secret).digest('hex');
export const webhookMatcher = (mode: z.infer<typeof environment>, digest: string) => ({
  environment: mode,
  endpoint: digest
});
