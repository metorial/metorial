import { createHash } from 'node:crypto';

export const webhookDigest = (secret: string) =>
  createHash('sha256').update('passslot:webhook:').update(secret.trim()).digest('hex');
