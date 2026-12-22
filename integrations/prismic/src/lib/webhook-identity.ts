import { createHash } from 'node:crypto';
import { z } from 'zod';

export const webhookSecret = z
  .string()
  .regex(/^[a-f0-9]{64}$/)
  .meta({
    title: 'Webhook secret',
    writeOnly: true,
    description:
      'Dedicated webhook secret: 64 lowercase hexadecimal characters, not an API token.'
  });

export const webhookMatcher = (repositoryName: string, secret: string) => ({
  repositoryName,
  webhookIdentity: createHash('sha256').update(secret).digest('hex')
});
