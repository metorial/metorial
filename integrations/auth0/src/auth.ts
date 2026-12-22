import { createApiServiceError, getOAuthExpiresAtFromExpiresIn, SlateAuth } from 'slates';
import { z } from 'zod';
import { auth0ServiceError } from './lib/errors';

const credentials = z.object({
  domain: z.string().describe('Your Auth0 tenant domain (e.g., your-tenant.auth0.com)'),
  clientId: z.string().describe('Client ID of the Machine-to-Machine Application'),
  clientSecret: z.string().describe('Client Secret of the Machine-to-Machine Application')
});
const tokenResponse = z.object({
  access_token: z.string().min(1),
  expires_in: z.number().positive()
});

const exchange = async (input: z.infer<typeof credentials>) => {
  const domain = input.domain
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/\/+$/, '')
    .toLowerCase();
  if (!/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?\.[a-z]{2,}$/.test(domain))
    throw auth0ServiceError('Auth0 requires a tenant hostname.');
  // Keep the entire credential exchange outside HTTP body tracing.
  const response = await fetch(`https://${domain}/oauth/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      grant_type: 'client_credentials',
      client_id: input.clientId,
      client_secret: input.clientSecret,
      audience: `https://${domain}/api/v2/`
    }),
    redirect: 'error',
    signal: AbortSignal.timeout(6000)
  }).catch(() => {
    throw auth0ServiceError('Auth0 token exchange failed.');
  });
  if (!response.ok)
    throw createApiServiceError(`Auth0 token exchange failed (HTTP ${response.status}).`, {
      upstreamStatus: response.status
    });
  const parsed = tokenResponse.safeParse(await response.json().catch(() => null));
  if (!parsed.success) throw auth0ServiceError('Auth0 returned an invalid token response.');
  return {
    output: {
      token: parsed.data.access_token,
      expiresAt: getOAuthExpiresAtFromExpiresIn(parsed.data.expires_in),
      domain
    }
  };
};

export let auth = SlateAuth.create()
  .output(
    z.object({
      token: z.string(),
      domain: z.string(),
      expiresAt: z.string().optional()
    })
  )
  .addCustomAuth({
    type: 'auth.custom',
    name: 'Client Credentials',
    key: 'client_credentials',

    inputSchema: credentials,
    getOutput: ctx => exchange(ctx.input),
    handleTokenRefresh: (ctx: { input: z.infer<typeof credentials> }) => exchange(ctx.input)
  });
