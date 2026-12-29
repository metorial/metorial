import { SlateAuth } from 'slates';
import { z } from 'zod';
import { TwoChatClient } from './lib/client';
import { signingSecret } from './lib/webhook-secret';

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
      token: z
        .string()
        .describe(
          'Your 2Chat API key. Generate one at https://app.2chat.io/developers?tab=api-access'
        ),
      webhookSigningSecret: signingSecret
        .optional()
        .describe(
          'Optional: account signing secret from Developer’s Portal → Webhooks, required for call events.'
        )
    }),

    getOutput: async ctx => {
      return {
        output: {
          token: ctx.input.token,
          ...(ctx.input.webhookSigningSecret
            ? { webhookSigningSecret: ctx.input.webhookSigningSecret }
            : {})
        }
      };
    },

    getProfile: async (ctx: { output: { token: string }; input: { token: string } }) => {
      // https://developers.2chat.co/docs/API/billing
      let { account } = await new TwoChatClient({ token: ctx.output.token }).getAccountInfo();

      return { profile: { id: account?.uuid, name: account?.name } };
    }
  });
