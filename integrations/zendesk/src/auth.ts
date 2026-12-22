import { createAxios, SlateAuth, type SlateAuthWithOauth } from '@slates/provider';
import { z } from 'zod';
import { zendeskApiError, zendeskServiceError } from './lib/errors';

let normalizeZendeskSubdomain = (raw: string) => {
  let subdomain = String(raw ?? '').trim();
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(subdomain)) {
    throw zendeskServiceError(
      'Zendesk subdomain must contain only letters, numbers, and hyphens (e.g. "mycompany").'
    );
  }
  return subdomain.toLowerCase();
};

let outputSchema = z.object({
  token: z.string(),
  tokenType: z.enum(['bearer', 'basic']).optional(),
  subdomain: z.string().optional(),
  refreshToken: z.string().optional(),
  expiresAt: z.string().optional(),
  webhookOAuthScopes: z.array(z.string()).optional()
});
let oauthInput = z.object({ subdomain: z.string().describe('Zendesk account subdomain') });
type ZendeskOAuth = SlateAuthWithOauth<
  z.infer<typeof oauthInput>,
  z.infer<typeof outputSchema>
>;

export let zendeskWebhookOAuthMethod = 'oauth_ticket_events';
// Tools that require permissions outside the opt-in ticket and user read grants.
export let standardZendeskToolAuthMethods = ['oauth', 'api_token'];
let webhookScopes = [
  {
    title: 'Webhooks Read',
    scope: 'webhooks:read',
    description: 'List webhooks and retrieve their signing secrets'
  },
  {
    title: 'Webhooks Write',
    scope: 'webhooks:write',
    description: 'Create and remove ticket event webhooks'
  },
  {
    title: 'Users Read',
    scope: 'users:read',
    description: 'Check the connected administrator identity'
  },
  { title: 'Tickets Read', scope: 'tickets:read', description: 'Read ticket events' }
];
export let zendeskWebhookScopeRequirements = webhookScopes.map(({ scope }) => scope);
export let canManageZendeskWebhooks = (scopes?: string[]) =>
  zendeskWebhookScopeRequirements.every(scope => scopes?.includes(scope));
export let zendeskWebhookCredentialMessage =
  'Connect as a Zendesk administrator with an API token or choose OAuth 2.0 (Ticket Events) and grant its webhook, user, and ticket permissions.';
let requireWebhookScopes = (scopes: string[] | undefined) => {
  if (!canManageZendeskWebhooks(scopes))
    throw zendeskServiceError(zendeskWebhookCredentialMessage);
};
let grantedScopes = (value: unknown) =>
  typeof value === 'string' ? value.trim().split(/\s+/).filter(Boolean) : undefined;

let toolScopes = [
  { title: 'Read', description: 'Read access to all resources', scope: 'read' },
  { title: 'Write', description: 'Write access to all resources', scope: 'write' },
  { title: 'Tickets Read', description: 'Read access to tickets', scope: 'tickets:read' },
  {
    title: 'Tickets Write',
    description: 'Write access to tickets',
    scope: 'tickets:write'
  },
  { title: 'Users Read', description: 'Read access to users', scope: 'users:read' },
  { title: 'Users Write', description: 'Write access to users', scope: 'users:write' },
  {
    title: 'Organizations Read',
    description: 'Read access to organizations',
    scope: 'organizations:read'
  },
  {
    title: 'Organizations Write',
    description: 'Write access to organizations',
    scope: 'organizations:write'
  },
  {
    title: 'Impersonate',
    description: 'Make requests on behalf of end users',
    scope: 'impersonate'
  }
];

let zendeskOAuth = (ticketEvents: boolean): ZendeskOAuth => ({
  type: 'auth.oauth',
  name: ticketEvents ? 'OAuth 2.0 (Ticket Events)' : 'OAuth 2.0',
  key: ticketEvents ? zendeskWebhookOAuthMethod : 'oauth',
  scopes: ticketEvents ? webhookScopes : toolScopes,
  inputSchema: oauthInput,
  getAuthorizationUrl: async ctx => {
    if (ticketEvents) requireWebhookScopes(ctx.scopes);
    let params = new URLSearchParams({
      response_type: 'code',
      redirect_uri: ctx.redirectUri,
      client_id: ctx.clientId,
      scope: ctx.scopes.join(' '),
      state: ctx.state
    });

    return {
      url: `https://${normalizeZendeskSubdomain(ctx.input.subdomain)}.zendesk.com/oauth/authorizations/new?${params.toString()}`,
      input: ctx.input
    };
  },

  handleCallback: async ctx => {
    if (ticketEvents) requireWebhookScopes(ctx.scopes);
    let data: any;

    try {
      let http = createAxios();

      let response = await http.post(
        `https://${normalizeZendeskSubdomain(ctx.input.subdomain)}.zendesk.com/oauth/tokens`,
        {
          grant_type: 'authorization_code',
          code: ctx.code,
          client_id: ctx.clientId,
          client_secret: ctx.clientSecret,
          redirect_uri: ctx.redirectUri,
          scope: ctx.scopes.join(' ')
        },
        {
          headers: { 'Content-Type': 'application/json' }
        }
      );

      data = response.data;
    } catch (error) {
      throw zendeskApiError(error, 'OAuth authorization code exchange');
    }

    if (typeof data.access_token !== 'string' || !data.access_token) {
      throw zendeskServiceError(
        'Zendesk OAuth token response did not include an access token.'
      );
    }

    let scopes = ticketEvents ? grantedScopes(data.scope) : undefined;
    if (ticketEvents) requireWebhookScopes(scopes);
    return {
      output: {
        token: data.access_token,
        tokenType: 'bearer' as const,
        subdomain: normalizeZendeskSubdomain(ctx.input.subdomain),
        refreshToken: data.refresh_token,
        webhookOAuthScopes: scopes,
        expiresAt: data.expires_in
          ? new Date(Date.now() + data.expires_in * 1000).toISOString()
          : undefined
      },
      input: ctx.input,
      ...(scopes ? { scopes } : {})
    };
  },

  handleTokenRefresh: async ctx => {
    if (!ctx.output.refreshToken) {
      if (ticketEvents && ctx.output.expiresAt) {
        throw zendeskServiceError(
          'Reconnect OAuth 2.0 (Ticket Events); the refresh token is missing.'
        );
      }
      return { output: ctx.output };
    }
    if (ticketEvents) requireWebhookScopes(ctx.scopes);

    let data: any;

    try {
      let http = createAxios();

      let response = await http.post(
        `https://${normalizeZendeskSubdomain(ctx.input.subdomain)}.zendesk.com/oauth/tokens`,
        {
          grant_type: 'refresh_token',
          refresh_token: ctx.output.refreshToken,
          client_id: ctx.clientId,
          client_secret: ctx.clientSecret,
          scope: ctx.scopes.join(' ')
        },
        {
          headers: { 'Content-Type': 'application/json' }
        }
      );

      data = response.data;
    } catch (error) {
      throw zendeskApiError(error, 'OAuth token refresh');
    }

    if (typeof data.access_token !== 'string' || !data.access_token) {
      throw zendeskServiceError(
        'Zendesk OAuth refresh response did not include an access token.'
      );
    }

    let scopes = ticketEvents
      ? (grantedScopes(data.scope) ??
        ctx.output.webhookOAuthScopes?.filter(scope => ctx.scopes.includes(scope)))
      : undefined;
    if (ticketEvents) requireWebhookScopes(scopes);
    return {
      output: {
        token: data.access_token,
        tokenType: 'bearer' as const,
        subdomain: normalizeZendeskSubdomain(ctx.input.subdomain),
        refreshToken: data.refresh_token || ctx.output.refreshToken,
        webhookOAuthScopes: scopes,
        expiresAt: data.expires_in
          ? new Date(Date.now() + data.expires_in * 1000).toISOString()
          : undefined
      },
      input: ctx.input
    };
  },

  getProfile: async ctx => {
    let user: any;

    try {
      let http = createAxios({
        baseURL: `https://${normalizeZendeskSubdomain(ctx.input.subdomain)}.zendesk.com/api/v2`,
        headers: {
          Authorization: `Bearer ${ctx.output.token}`
        }
      });

      let response = await http.get('/users/me.json');
      user = response.data.user;
    } catch (error) {
      throw zendeskApiError(error, 'OAuth profile fetch');
    }

    if (!user) {
      throw zendeskServiceError('Zendesk profile response did not include a user.');
    }
    if (ticketEvents && user.role !== 'admin') {
      throw zendeskServiceError(zendeskWebhookCredentialMessage);
    }

    return {
      profile: {
        id: String(user.id),
        email: user.email,
        name: user.name,
        imageUrl: user.photo?.content_url,
        role: user.role
      }
    };
  }
});

export let auth = SlateAuth.create()
  .output(outputSchema)
  .addOauth(zendeskOAuth(false))
  .addOauth(zendeskOAuth(true))
  .addCustomAuth({
    type: 'auth.custom',
    name: 'API Token',
    key: 'api_token',

    inputSchema: z.object({
      subdomain: z.string().describe('Zendesk account subdomain'),
      email: z.string().describe('Email address of a verified Zendesk user'),
      token: z.string().describe('API token generated from Zendesk Admin Center')
    }),

    getOutput: async ctx => {
      let subdomain = normalizeZendeskSubdomain(ctx.input.subdomain);
      let credentials = `${ctx.input.email}/token:${ctx.input.token}`;
      let encodedToken = btoa(credentials);

      return {
        output: {
          token: encodedToken,
          tokenType: 'basic' as const,
          subdomain
        }
      };
    },

    getProfile: async (ctx: any) => {
      let user: any;

      try {
        let http = createAxios({
          baseURL: `https://${normalizeZendeskSubdomain(ctx.input.subdomain)}.zendesk.com/api/v2`,
          headers: {
            Authorization: `Basic ${ctx.output.token}`
          }
        });

        let response = await http.get('/users/me.json');
        user = response.data.user;
      } catch (error) {
        throw zendeskApiError(error, 'API token profile fetch');
      }

      if (!user) {
        throw zendeskServiceError('Zendesk profile response did not include a user.');
      }

      return {
        profile: {
          id: String(user.id),
          email: user.email,
          name: user.name,
          imageUrl: user.photo?.content_url,
          role: user.role
        }
      };
    }
  });
