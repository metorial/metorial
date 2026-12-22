import { SlateAuth } from 'slates';
import { z } from 'zod';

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
          'Use a personal key (kpat-) from Kadoa Settings > API key or a service account key (ksa-) from Settings > Service accounts. Use the Viewer role for read-only access. Existing shared team keys (tk-) also work.'
        )
    }),
    getOutput: async ctx => ({
      output: {
        token: ctx.input.apiKey
      }
    })
  });
