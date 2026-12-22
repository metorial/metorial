import { z } from 'zod';

export const signingSecret = z.string().trim().min(1).max(512).meta({
  title: 'Domain webhook signing secret',
  description: 'Secret generated in Webhooks for the verified sending domain.'
});
