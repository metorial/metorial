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
    name: 'Push API Key',
    key: 'push_api_key',
    inputSchema: z.object({
      pushKey: z
        .string()
        .describe(
          'Your Userlist Push API Key. Found in Push API settings in your Userlist account.'
        ),
      webhookSigningSecret: z
        .string()
        .min(1)
        .optional()
        .describe(
          'The signing secret from the Userlist webhook endpoint. Needed only to receive webhook events.'
        )
    }),
    getOutput: async ctx => {
      return {
        output: {
          token: ctx.input.pushKey,
          webhookSigningSecret: ctx.input.webhookSigningSecret
        }
      };
    }
  });
