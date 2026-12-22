import { SlateAuth } from 'slates';
import { z } from 'zod';
import { signingKeys } from './triggers/identity';

export let auth = SlateAuth.create()
  .output(
    z.object({
      token: z.string(),
      webhookSigningKeys: signingKeys.optional()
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
          'Your DocsBot API key. Generate one from the API Keys section of your DocsBot dashboard.'
        ),
      webhookSigningKeys: signingKeys.optional()
    }),
    getOutput: async ctx => {
      return {
        output: {
          token: ctx.input.token,
          ...(ctx.input.webhookSigningKeys
            ? { webhookSigningKeys: ctx.input.webhookSigningKeys }
            : {})
        }
      };
    }
  });
