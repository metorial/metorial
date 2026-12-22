import { createApiServiceError, SlateAuth } from 'slates';
import { z } from 'zod';
import { newKeyHint } from './lib/client';

export let auth = SlateAuth.create()
  .output(
    z.object({
      token: z.string()
    })
  )
  .addTokenAuth({
    type: 'auth.token',
    name: 'API Key',
    key: 'api_key',
    inputSchema: z.object({
      apiKey: z
        .string()
        .describe(
          'Productlane API key starting with pl_v2_, created under Settings → Integrations → API. Choose Full access, or grant the scopes your tools need (workspace and member tools need admin). Older pl_v1_ keys no longer work.'
        )
    }),
    getOutput: async ctx => {
      let token = ctx.input.apiKey.trim();
      if (token.startsWith('pl_v1_')) throw createApiServiceError(newKeyHint);
      return {
        output: { token }
      };
    }
  });
