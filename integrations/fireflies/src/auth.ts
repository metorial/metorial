import { createAxios, SlateAuth } from 'slates';
import { z } from 'zod';
import { firefliesApiError } from './lib/errors';
import { signingSecretSchema, webhookSecretDigest } from './lib/webhook-identity';

let httpClient = createAxios({
  baseURL: 'https://api.fireflies.ai'
});

export let auth = SlateAuth.create()
  .output(
    z.object({
      token: z.string(),
      signingSecretDigest: z
        .string()
        .regex(/^[a-f0-9]{64}$/)
        .optional()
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
          'Your Fireflies.ai API key. Find it under Integrations > Fireflies API in your dashboard.'
        ),
      webhookSigningSecret: signingSecretSchema
        .optional()
        .describe(
          'For meeting events only. Use the generated signing secret from webhook setup.'
        )
    }),
    getOutput: async ctx => {
      return {
        output: {
          token: ctx.input.apiKey,
          signingSecretDigest: ctx.input.webhookSigningSecret
            ? webhookSecretDigest(ctx.input.webhookSigningSecret)
            : undefined
        }
      };
    },
    getProfile: async (ctx: { output: { token: string }; input: { apiKey: string } }) => {
      try {
        let response = await httpClient.post(
          '/graphql',
          {
            query: `query { user { user_id name email } }`
          },
          {
            headers: {
              Authorization: `Bearer ${ctx.output.token}`,
              'Content-Type': 'application/json'
            }
          }
        );

        if (response.data.errors?.length) {
          throw firefliesApiError({ data: response.data }, 'get auth profile');
        }

        let user = response.data.data?.user;

        return {
          profile: {
            id: user?.user_id,
            name: user?.name,
            email: user?.email
          }
        };
      } catch (error) {
        throw firefliesApiError(error, 'get auth profile');
      }
    }
  });
