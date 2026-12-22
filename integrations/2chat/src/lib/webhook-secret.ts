import { Buffer } from 'node:buffer';
import { z } from 'zod';

export const signingSecret = z
  .string()
  .trim()
  .regex(/^whsec_[A-Za-z0-9+/]+={0,2}$/)
  .refine(value => Buffer.from(value.slice(6), 'base64').length >= 16);
