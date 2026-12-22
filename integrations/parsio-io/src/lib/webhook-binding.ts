import { createHash } from 'node:crypto';
import { z } from 'zod';

export const pairingTokenSchema = z
  .string()
  .trim()
  .regex(/^[a-f0-9]{64}$/)
  .meta({
    title: 'Webhook pairing token',
    description:
      'Use the same private 32-byte hexadecimal token for the webhook and intended connection.'
  });

export const webhookBindingSchema = z.string().regex(/^[a-f0-9]{64}$/);

export const webhookBinding = (token: string) =>
  createHash('sha256')
    .update('parsio-io-webhook:')
    .update(Buffer.from(token, 'hex'))
    .digest('hex');

export const webhookMatchers = (binding: string | undefined) => (binding ? [{ binding }] : []);
