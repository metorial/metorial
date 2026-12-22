import { createHash } from 'node:crypto';
import { z } from 'zod';

export const pairingTokenSchema = z
  .string()
  .regex(/^[a-f0-9]{64}$/)
  .meta({
    title: 'Humanitix webhook pairing token',
    description:
      'Use the same private 32-byte hexadecimal token for the webhook and intended connection.'
  });

export const webhookBinding = (token: string) =>
  createHash('sha256')
    .update('humanitix-webhook:')
    .update(Buffer.from(token, 'hex'))
    .digest('hex');
