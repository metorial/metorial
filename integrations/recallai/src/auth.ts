import { SlateAuth } from 'slates';
import { z } from 'zod';
import { verificationDigest, verificationSecretSchema } from './lib/webhook-identity';

export let auth = SlateAuth.create()
  .output(
    z.object({
      token: z.string().min(1).describe('Recall.ai API key'),
      webhookSecretDigest: z.string().length(64).optional()
    })
  )
  .addTokenAuth({
    type: 'auth.token',
    name: 'API Key',
    key: 'api_key',
    inputSchema: z.object({
      token: z.string().min(1).describe('Your Recall.ai API key from the dashboard'),
      webhookSecret: verificationSecretSchema
        .optional()
        .describe('For bot events only. Use the same signing secret as in webhook setup.')
    }),
    getOutput: async ctx => {
      return {
        output: {
          token: ctx.input.token,
          webhookSecretDigest: ctx.input.webhookSecret
            ? verificationDigest(ctx.input.webhookSecret)
            : undefined
        }
      };
    }
  });
