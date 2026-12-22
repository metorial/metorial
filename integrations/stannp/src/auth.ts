import { SlateAuth } from 'slates';
import { z } from 'zod';
import { Client } from './lib/client';
import { secretDigest, signingSecret, webhookSecretDigest } from './lib/webhook-identity';

export let auth = SlateAuth.create()
  .output(
    z.object({
      token: z.string(),
      region: z.enum(['us', 'uk']).optional(),
      webhookSecretDigest: webhookSecretDigest.optional()
    })
  )
  .addTokenAuth({
    type: 'auth.token',
    name: 'API Key',
    key: 'api_key',
    inputSchema: z.object({
      token: z.string().describe('Your Stannp API key from your account settings'),
      region: z
        .enum(['us', 'uk'])
        .default('us')
        .describe('Region of your Stannp account: US or UK/EU'),
      webhookSigningSecret: signingSecret.optional()
    }),
    getOutput: async ({ input }) => ({
      output: {
        token: input.token,
        region: input.region,
        webhookSecretDigest: input.webhookSigningSecret
          ? secretDigest(input.webhookSigningSecret)
          : undefined
      }
    }),
    getProfile: async ({ output }: { output: { token: string; region?: 'us' | 'uk' } }) => {
      let data = await new Client({
        token: output.token,
        region: output.region ?? 'us',
        useKeyHeader: true
      }).getAccountInfo();
      return {
        profile: {
          id: data?.id != null ? String(data.id) : undefined,
          email: data?.email ?? undefined,
          name: data?.firstname ? `${data.firstname} ${data.lastname || ''}`.trim() : undefined
        }
      };
    }
  });
