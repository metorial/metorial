import { createHash } from 'node:crypto';
import { z } from 'zod';

export let caliperKeySchema = z.string().trim().uuid();

export let caliperMatcher = (apiKey: string) => ({
  caliperStore: createHash('sha256')
    .update('blackboard:caliper-store:')
    .update(apiKey)
    .digest('hex')
});
