import { z } from 'zod';

export const signingSecret = z
  .string()
  .trim()
  .regex(/^whsec_[A-Za-z0-9+/]{22,}={0,2}$/)
  .max(512)
  .meta({
    title: 'Transactional webhook signing secret',
    description: 'Signing secret shown when creating a Mailercloud transactional webhook.'
  });
