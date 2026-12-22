import { SlateAuth } from 'slates';
import { z } from 'zod';
import { secretDigest, signingSecret } from './lib/webhook-identity';

export let auth = SlateAuth.create()
  .output(
    z.object({
      token: z.string(),
      webhookSecretDigest: z
        .string()
        .regex(/^[a-f0-9]{64}$/)
        .optional()
    })
  )
  .addTokenAuth({
    type: 'auth.token',
    name: 'API Key',
    key: 'api_key',
    inputSchema: z.object({
      apiKey: z
        .string()
        .describe(
          'Your Lob API key (test or live). Found in Dashboard > Settings > API Keys.'
        ),
      webhookSigningSecret: signingSecret.optional()
    }),
    getOutput: async ctx => {
      return {
        output: {
          token: ctx.input.apiKey,
          webhookSecretDigest: ctx.input.webhookSigningSecret
            ? secretDigest(ctx.input.webhookSigningSecret)
            : undefined
        }
      };
    }
  });
