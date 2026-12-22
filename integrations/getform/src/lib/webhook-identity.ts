import { createHash } from 'node:crypto';
import { z } from 'zod';

export const signingSecret = z
  .string()
  .trim()
  .regex(/^whsec_[A-Za-z0-9_=-]+$/);

export const webhookFingerprint = (secret: string) =>
  createHash('sha256').update('forminit:workflow-webhook:').update(secret).digest('hex');
