import { createApiServiceError, parseWithServiceError, SlateAuth } from 'slates';
import { z } from 'zod';
import {
  deriveWebhookRoutingId,
  webhookRoutingIdSchema,
  webhookRoutingTokenSchema
} from './lib/webhook-identity';

export let auth = SlateAuth.create()
  .output(
    z.object({
      token: z.string(),
      webhookRoutingId: webhookRoutingIdSchema.optional()
    })
  )
  .addTokenAuth({
    type: 'auth.token',
    name: 'API Token',
    key: 'api_token',
    inputSchema: z.object({
      token: z.string().describe('Moz API token from https://moz.com/api/dashboard'),
      webhookRoutingToken: webhookRoutingTokenSchema.optional()
    }),
    getOutput: async ctx => {
      if (!ctx.input.token.trim()) {
        throw createApiServiceError('Enter a Moz API token from the API dashboard.');
      }
      const pairingToken =
        ctx.input.webhookRoutingToken === undefined
          ? undefined
          : parseWithServiceError(
              webhookRoutingTokenSchema,
              ctx.input.webhookRoutingToken,
              'Enter the private 64-character hexadecimal webhook pairing token.'
            );
      return {
        output: {
          token: ctx.input.token,
          ...(pairingToken ? { webhookRoutingId: deriveWebhookRoutingId(pairingToken) } : {})
        }
      };
    }
  })
  .addCustomAuth({
    type: 'auth.custom',
    name: 'Basic Auth (Legacy)',
    key: 'basic_auth',
    inputSchema: z.object({
      accessId: z.string().describe('Moz Access ID'),
      secretKey: z.string().describe('Moz Secret Key')
    }),
    getOutput: async ctx => {
      if (!ctx.input.accessId.trim() || !ctx.input.secretKey.trim()) {
        throw createApiServiceError('Enter both the Moz Access ID and Secret Key.');
      }
      let encoded = Buffer.from(`${ctx.input.accessId}:${ctx.input.secretKey}`).toString(
        'base64'
      );
      return {
        output: {
          token: `Basic ${encoded}`
        }
      };
    }
  });
