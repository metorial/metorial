import { SlateAuth } from '@slates/provider';
import { z } from 'zod';
import { apiDomainSchema, Client, standardDomain } from './lib/client';
import { jotformServiceError } from './lib/errors';

export let auth = SlateAuth.create()
  .output(
    z.object({
      token: z.string().describe('JotForm API key'),
      apiDomain: apiDomainSchema.optional()
    })
  )
  .addTokenAuth({
    type: 'auth.token',
    name: 'API Key',
    key: 'api_key',

    inputSchema: z.object({
      token: z.string().describe('Your JotForm API key. Generate one at Settings > API.'),
      apiDomain: apiDomainSchema
        .optional()
        .describe(
          'Select the API domain for your account. Standard accounts use api.jotform.com by default. EU and HIPAA accounts need their regional domain.'
        )
    }),

    getOutput: async ctx => {
      return {
        output: {
          token: ctx.input.token,
          apiDomain: ctx.input.apiDomain ?? standardDomain
        }
      };
    },

    getProfile: async (ctx: {
      output: { token: string; apiDomain?: string };
      input: { token: string; apiDomain?: string };
      config?: Record<string, unknown>;
    }) => {
      const apiDomain = ctx.output.apiDomain ?? ctx.input.apiDomain ?? ctx.config?.apiDomain;
      if (!apiDomain)
        throw jotformServiceError('Reconnect Jotform to confirm the API region.');
      const client = new Client({ token: ctx.output.token, apiDomain });

      let user = await client.getUser();

      if (!user?.username) {
        throw jotformServiceError('Jotform profile response did not include a username.');
      }

      return {
        profile: {
          id: user.username,
          email: user.email,
          name: user.name
        }
      };
    }
  });
