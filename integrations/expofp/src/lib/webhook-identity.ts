import { createHash } from 'node:crypto';
import { z } from 'zod';

export let webhookSecretSchema = z
  .string()
  .trim()
  .regex(/^whsec_\S+$/)
  .max(512);

// Both sides know the account-specific webhook secret, but matchers never carry it.
export let webhookAccount = (secret: string) =>
  createHash('sha256').update('expofp:webhook-account:').update(secret).digest('hex');
