import { createApiServiceError, SlateAuth } from 'slates';
import { z } from 'zod';
import { signingSecret, webhookFingerprint } from './lib/webhook-identity';

export let auth = SlateAuth.create()
  .output(
    z.object({
      token: z
        .string()
        .describe(
          'API key for the Forminit API (X-API-Key header) or legacy Getform API token (query parameter).'
        ),
      webhookFingerprint: z.string().optional()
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
          'Your Forminit API key or legacy Getform form-specific API token. Generate from Account -> API Tokens in the Forminit dashboard, or find under Form Settings in the Getform dashboard.'
        ),
      webhookSigningSecret: signingSecret
        .optional()
        .describe(
          'Optional: the signing secret from the Forminit workflow step you want to receive events from.'
        )
    }),
    getOutput: async ctx => {
      let token = ctx.input.token.trim();
      if (!token) {
        throw createApiServiceError('Enter a Forminit API key or legacy Getform API token.');
      }
      return {
        output: {
          token,
          ...(ctx.input.webhookSigningSecret
            ? { webhookFingerprint: webhookFingerprint(ctx.input.webhookSigningSecret) }
            : {})
        }
      };
    }
  });
