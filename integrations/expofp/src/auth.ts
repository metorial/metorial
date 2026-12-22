import { SlateAuth } from 'slates';
import { z } from 'zod';
import { Client } from './lib/client';
import { webhookAccount, webhookSecretSchema } from './lib/webhook-identity';

export let auth = SlateAuth.create()
  .output(
    z.object({
      token: z.string(),
      webhookAccount: z.string().optional(),
      previousWebhookAccount: z.string().optional()
    })
  )
  .addTokenAuth({
    type: 'auth.token',
    name: 'API Token',
    key: 'api_token',
    inputSchema: z.object({
      apiToken: z
        .string()
        .describe('API token from your ExpoFP account (Account → Profile → API Token)'),
      webhookSecret: webhookSecretSchema
        .optional()
        .describe('Account webhook signing secret. Required only to receive events.'),
      previousWebhookSecret: webhookSecretSchema
        .optional()
        .describe('Previous signing secret from the same account, only while rotating keys.')
    }),
    getOutput: async ctx => {
      let token = ctx.input.apiToken.trim();
      new Client(token);
      return {
        output: {
          token,
          webhookAccount: ctx.input.webhookSecret
            ? webhookAccount(ctx.input.webhookSecret)
            : undefined,
          previousWebhookAccount: ctx.input.previousWebhookSecret
            ? webhookAccount(ctx.input.previousWebhookSecret)
            : undefined
        }
      };
    },
    getProfile: async (ctx: { output: { token: string }; input: { apiToken: string } }) => {
      let count = await new Client(ctx.output.token).getEventCount();
      return {
        profile: {
          name: `ExpoFP Account (${count} events)`
        }
      };
    }
  });
