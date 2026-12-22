import { createApiServiceError, SlateAuth } from 'slates';
import { z } from 'zod';
import { webhookDigest } from './lib/webhook-identity';

export let auth = SlateAuth.create()
  .output(
    z.object({
      token: z.string(),
      webhookDigest: z.string().optional()
    })
  )
  .addTokenAuth({
    type: 'auth.token',
    name: 'App Key',
    key: 'app_key',
    inputSchema: z.object({
      appKey: z.string().describe('PassSlot App Key used for API authentication'),
      webhookSecret: z
        .string()
        .optional()
        .describe('Optional: secret of the PassSlot webhook whose events you want to receive.')
    }),
    getOutput: async ctx => {
      if (!ctx.input.appKey.trim()) {
        throw createApiServiceError('Enter a PassSlot App Key.');
      }
      return {
        output: {
          token: ctx.input.appKey,
          ...(ctx.input.webhookSecret?.trim()
            ? { webhookDigest: webhookDigest(ctx.input.webhookSecret) }
            : {})
        }
      };
    }
  });
