import { createHash } from 'node:crypto';
import { z } from 'zod';

export const reportSecret = z
  .string()
  .regex(/^[a-f0-9]{64}$/)
  .meta({
    title: 'SMS webhook secret',
    description:
      'Dedicated random 32-byte value in lowercase hexadecimal. Do not use the MSG91 Authkey.'
  });

export const reportMatcher = (secret: string) => ({
  smsWebhook: createHash('sha256').update(secret).digest('hex')
});
