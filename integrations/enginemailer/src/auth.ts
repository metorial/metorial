import { SlateAuth } from 'slates';
import { z } from 'zod';
import { signingSecret } from './triggers/signing-secret';

export let auth = SlateAuth.create()
  .output(
    z.object({
      token: z.string(),
      webhookSigningSecret: signingSecret.optional()
    })
  )
  .addTokenAuth({
    type: 'auth.token',
    name: 'API Key',
    key: 'api_key',

    inputSchema: z.object({
      apiKey: z.string().describe('Enginemailer API key from Account → API Keys'),
      webhookSigningSecret: signingSecret.optional()
    }),

    getOutput: async ctx => {
      return {
        output: {
          token: ctx.input.apiKey,
          webhookSigningSecret: ctx.input.webhookSigningSecret
        }
      };
    }
  });
