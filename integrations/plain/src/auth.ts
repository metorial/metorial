import { SlateAuth } from 'slates';
import { z } from 'zod';
import { Client } from './lib/client';

export let auth = SlateAuth.create()
  .output(
    z.object({
      token: z.string(),
      webhookSigningSecret: z.string().optional()
    })
  )
  .addTokenAuth({
    type: 'auth.token',
    name: 'API Key',
    key: 'api_key',
    inputSchema: z.object({
      token: z.string().describe('Plain API key (created under Settings > Machine Users)'),
      webhookSigningSecret: z
        .string()
        .trim()
        .min(1)
        .optional()
        .describe(
          'For event subscriptions only: the HMAC secret from Plain Settings > Request signing.'
        )
    }),
    getOutput: async ctx => {
      return {
        output: {
          token: ctx.input.token,
          webhookSigningSecret: ctx.input.webhookSigningSecret
        }
      };
    },
    getProfile: async (ctx: { output: { token: string } }) => {
      let identity = await new Client({ token: ctx.output.token }).getCurrentIdentity();
      return {
        profile: {
          id: identity.myMachineUser.id,
          name: `${identity.myMachineUser.fullName} (${identity.myWorkspace.name})`
        }
      };
    }
  });
