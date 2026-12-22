import { SlateAuth } from 'slates';
import { z } from 'zod';
import { docusealSigningSecret, docusealWebhookDigest } from './lib/webhook-identity';

export let auth = SlateAuth.create()
  .output(
    z.object({
      token: z.string().describe('DocuSeal API key'),
      webhookDigest: z.string().optional()
    })
  )
  .addTokenAuth({
    type: 'auth.token',
    name: 'API Key',
    key: 'api_key',
    inputSchema: z.object({
      token: z.string().describe('DocuSeal API key from your console (Settings > API)'),
      webhookSigningSecret: docusealSigningSecret
        .optional()
        .describe(
          'Optional: enter the webhook HMAC signing secret to receive events for that endpoint.'
        )
    }),
    getOutput: async ctx => {
      return {
        output: {
          token: ctx.input.token,
          ...(ctx.input.webhookSigningSecret
            ? { webhookDigest: docusealWebhookDigest(ctx.input.webhookSigningSecret) }
            : {})
        }
      };
    }
  });
