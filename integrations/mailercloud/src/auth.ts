import { SlateAuth } from 'slates';
import { z } from 'zod';

import { Client } from './lib/client';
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
      apiKey: z
        .string()
        .describe('Your Mailercloud API key. Found under Account > Integrations > API Keys.'),
      webhookSigningSecret: signingSecret.optional()
    }),

    getOutput: async ctx => {
      return {
        output: {
          token: ctx.input.apiKey,
          webhookSigningSecret: ctx.input.webhookSigningSecret
        }
      };
    },

    getProfile: async (ctx: { output: { token: string }; input: { apiKey: string } }) => {
      let response = await new Client({ token: ctx.output.token }).getAccountPlan();

      return {
        profile: {
          name: response?.data?.name ?? undefined,
          email: response?.data?.email ?? undefined
        }
      };
    }
  });
