import { createHash } from 'node:crypto';

export const webhookFingerprint = (token: string) =>
  createHash('sha256').update('rentman:webhook:').update(token.trim()).digest('hex');
