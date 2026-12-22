import { SlateAuth } from 'slates';
import { z } from 'zod';
import { routingDigest, routingKey } from './lib/webhook-routing';

export let auth = SlateAuth.create()
  .output(
    z.object({
      token: z.string(),
      webhookRoutingDigest: routingKey.optional()
    })
  )
  .addTokenAuth({
    type: 'auth.token',
    name: 'API Token',
    key: 'api_token',
    inputSchema: z.object({
      apiToken: z
        .string()
        .describe(
          'Clearout API token. Create one from the Developer tab in the Clearout App.'
        ),
      webhookRoutingKey: routingKey
        .optional()
        .describe(
          'Optional for API tools. For events, paste the routing key from webhook setup.'
        )
    }),
    getOutput: async ctx => {
      return {
        output: {
          token: ctx.input.apiToken,
          webhookRoutingDigest: ctx.input.webhookRoutingKey
            ? routingDigest(ctx.input.webhookRoutingKey)
            : undefined
        }
      };
    }
  });
