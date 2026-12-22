import { SlateAuth } from 'slates';
import { z } from 'zod';
import { deliveryTokenDigest, deliveryTokenSchema } from './lib/webhook-identity';

export let auth = SlateAuth.create()
  .output(
    z.object({
      token: z.string(),
      webhookTokenDigest: z.string().length(64).optional()
    })
  )
  .addTokenAuth({
    type: 'auth.token',
    name: 'API Key',
    key: 'api_key',
    inputSchema: z.object({
      apiKey: z
        .string()
        .min(1)
        .describe(
          'tl;dv API key. Generate one at https://tldv.io/app/settings/personal-settings/api-keys. API access requires an eligible Pro, Business or Enterprise plan.'
        ),
      webhookToken: deliveryTokenSchema
        .optional()
        .describe('For meeting events only. Use the same delivery token as in webhook setup.')
    }),
    getOutput: async ctx => {
      return {
        output: {
          token: ctx.input.apiKey,
          webhookTokenDigest: ctx.input.webhookToken
            ? deliveryTokenDigest(ctx.input.webhookToken)
            : undefined
        }
      };
    }
  });
