import { SlateAuth } from 'slates';
import { z } from 'zod';

export let auth = SlateAuth.create()
  .output(
    z.object({
      token: z.string(),
      webhookSigningSecret: z.string().min(1).optional()
    })
  )
  .addTokenAuth({
    type: 'auth.token',
    name: 'API Key',
    key: 'api_key',

    inputSchema: z.object({
      token: z
        .string()
        .describe(
          'Chameleon Account Secret API key. Found at https://app.chameleon.io/settings/tokens'
        ),
      webhookSigningSecret: z
        .string()
        .min(1)
        .optional()
        .describe(
          'The account’s outgoing webhook secret, found in Chameleon webhook settings. Needed only to receive webhook events.'
        )
    }),

    getOutput: async ctx => {
      return {
        output: {
          token: ctx.input.token,
          webhookSigningSecret: ctx.input.webhookSigningSecret
        }
      };
    }
  });
