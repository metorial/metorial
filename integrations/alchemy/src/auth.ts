import { createApiServiceError, SlateAuth } from 'slates';
import { z } from 'zod';
import { webhookDigest } from './lib/webhook-identity';

export let auth = SlateAuth.create()
  .output(
    z.object({
      token: z.string().describe('Alchemy API key for authenticating requests'),
      webhookDigest: z.string().optional()
    })
  )
  .addTokenAuth({
    type: 'auth.token',
    name: 'API Key',
    key: 'api_key',
    inputSchema: z.object({
      apiKey: z.string().describe('Alchemy API key from the Alchemy Dashboard'),
      webhookSigningKey: z
        .string()
        .optional()
        .describe(
          'Optional: the signing key of your Alchemy webhook, to receive its events on this connection.'
        )
    }),
    getOutput: async ctx => {
      if (!ctx.input.apiKey.trim())
        throw createApiServiceError('An Alchemy API key is required.');
      return {
        output: {
          token: ctx.input.apiKey,
          ...(ctx.input.webhookSigningKey?.trim()
            ? { webhookDigest: webhookDigest(ctx.input.webhookSigningKey) }
            : {})
        }
      };
    }
  });
