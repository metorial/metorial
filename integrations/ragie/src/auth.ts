import { SlateAuth, seenEntryKey } from 'slates';
import { z } from 'zod';

export let auth = SlateAuth.create()
  .output(
    z.object({
      token: z.string(),
      webhookSecretDigest: z.string().optional()
    })
  )
  .addTokenAuth({
    type: 'auth.token',
    name: 'API Key',
    key: 'api_key',
    inputSchema: z.object({
      token: z
        .string()
        .describe('Ragie API key. Obtain from https://secure.ragie.ai/api-keys'),
      webhookSigningSecret: z
        .string()
        .optional()
        .describe('Signing secret of your Ragie webhook endpoint. Required only for triggers.')
    }),
    getOutput: async ctx => {
      return {
        output: {
          token: ctx.input.token,
          ...(ctx.input.webhookSigningSecret?.trim()
            ? { webhookSecretDigest: seenEntryKey(ctx.input.webhookSigningSecret.trim()) }
            : {})
        }
      };
    }
  });
