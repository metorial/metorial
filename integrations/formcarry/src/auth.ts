import { createApiServiceError, parseWithServiceError, SlateAuth } from 'slates';
import { z } from 'zod';
import { Client } from './lib/client';
import { TriggerClient } from './triggers/client';

const triggerIdentity = z.object({
  type: z.literal('key'),
  teams: z.array(z.object({ scopes: z.array(z.string()) }))
});

export let auth = SlateAuth.create()
  .output(
    z.object({
      token: z.string(),
      triggerToken: z.string().optional()
    })
  )
  .addTokenAuth({
    type: 'auth.token',
    name: 'API Key',
    key: 'api_key',

    inputSchema: z.object({
      apiKey: z
        .string()
        .min(1)
        .describe(
          'Your Formcarry team API key, found under the Integrations section of the dashboard.'
        ),
      triggerApiKey: z
        .string()
        .trim()
        .min(1)
        .optional()
        .describe(
          'Optional: a current Formcarry API key with forms:read and submissions:read for submission events.'
        )
    }),

    getOutput: async ctx => {
      let client = new Client({ token: ctx.input.apiKey });
      await client.authenticate();

      const triggerToken = ctx.input.triggerApiKey;
      if (triggerToken) {
        const identity = parseWithServiceError(
          triggerIdentity,
          await new TriggerClient(triggerToken).getIdentity(),
          'Formcarry did not identify a valid API key for submission events.'
        );
        if (
          !identity.teams.some(
            team =>
              team.scopes.includes('forms:read') && team.scopes.includes('submissions:read')
          )
        )
          throw createApiServiceError(
            'The Formcarry key for submission events needs forms:read and submissions:read on the same team.'
          );
      }

      return {
        output: {
          token: ctx.input.apiKey.trim(),
          ...(triggerToken ? { triggerToken } : {})
        }
      };
    }
  });
