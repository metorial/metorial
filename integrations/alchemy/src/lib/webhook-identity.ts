import { createHash } from 'node:crypto';

export let webhookDigest = (signingKey: string) =>
  createHash('sha256').update(signingKey.trim()).digest('hex');
