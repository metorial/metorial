import { createAxios, SlateAuth, type SlateAuthWithOauth } from 'slates';
import { z } from 'zod';

let linearApi = createAxios({
  baseURL: 'https://api.linear.app'
});

let outputSchema = z.object({
  token: z.string(),
  refreshToken: z.string().optional(),
  expiresAt: z.string().optional(),
  actor: z.literal('app').optional()
});

type AuthOutput = z.infer<typeof outputSchema>;

let sharedScopes = [
  {
    title: 'Read',
    description: "Read access for the user's account.",
    scope: 'read'
  },
  {
    title: 'Write',
    description: "Write access for the user's account.",
    scope: 'write'
  },
  {
    title: 'Create Issues',
    description: 'Allows creating new issues and their attachments only.',
    scope: 'issues:create'
  },
  {
    title: 'Create Comments',
    description: 'Allows creating new issue comments only.',
    scope: 'comments:create'
  }
];

// With `actor: 'app'` Linear installs the app in a workspace, where it has a user of its own.
let createLinearOauth = (opts: {
  name: string;
  key: string;
  actor?: 'app';
  scopes: { title: string; description: string; scope: string }[];
}): SlateAuthWithOauth<Record<string, never>, AuthOutput> => ({
  type: 'auth.oauth',
  name: opts.name,
  key: opts.key,
  docs: [
    {
      type: 'docs.auth.oauth',
      name: 'OAuth documentation',
      url: 'https://linear.app/developers/oauth-2-0-authentication'
    },
    {
      type: 'docs.auth.oauth_scopes',
      name: 'OAuth scopes',
      url: 'https://linear.app/developers/oauth-2-0-authentication'
    }
  ],

  scopes: [...sharedScopes, ...opts.scopes],

  getAuthorizationUrl: async ctx => {
    let params = new URLSearchParams({
      client_id: ctx.clientId,
      redirect_uri: ctx.redirectUri,
      response_type: 'code',
      scope: ctx.scopes.join(','),
      state: ctx.state,
      prompt: 'consent'
    });
    if (opts.actor) params.set('actor', opts.actor);

    return {
      url: `https://linear.app/oauth/authorize?${params.toString()}`
    };
  },

  handleCallback: async ctx => {
    let response = await linearApi.post(
      '/oauth/token',
      {
        code: ctx.code,
        redirect_uri: ctx.redirectUri,
        client_id: ctx.clientId,
        client_secret: ctx.clientSecret,
        grant_type: 'authorization_code'
      },
      {
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded'
        }
      }
    );

    let data = response.data;

    let expiresAt = data.expires_in
      ? new Date(Date.now() + data.expires_in * 1000).toISOString()
      : undefined;

    return {
      output: {
        token: data.access_token,
        refreshToken: data.refresh_token,
        expiresAt,
        ...(opts.actor ? { actor: opts.actor } : {})
      }
    };
  },

  handleTokenRefresh: async ctx => {
    if (!ctx.output.refreshToken) {
      return { output: ctx.output };
    }

    let response = await linearApi.post(
      '/oauth/token',
      {
        refresh_token: ctx.output.refreshToken,
        client_id: ctx.clientId,
        client_secret: ctx.clientSecret,
        grant_type: 'refresh_token'
      },
      {
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded'
        }
      }
    );

    let data = response.data;

    let expiresAt = data.expires_in
      ? new Date(Date.now() + data.expires_in * 1000).toISOString()
      : undefined;

    return {
      output: {
        ...ctx.output,
        token: data.access_token,
        refreshToken: data.refresh_token || ctx.output.refreshToken,
        expiresAt
      }
    };
  },

  getProfile: async ctx => {
    let response = await linearApi.post(
      '/graphql',
      {
        query: `query { viewer { id name email displayName avatarUrl ${opts.actor ? 'organization { name }' : ''} } }`
      },
      {
        headers: {
          Authorization: `Bearer ${ctx.output.token}`,
          'Content-Type': 'application/json'
        }
      }
    );

    let viewer = response.data?.data?.viewer;
    let name = viewer?.displayName || viewer?.name;
    let workspace = viewer?.organization?.name;

    return {
      profile: {
        id: viewer?.id,
        email: viewer?.email,
        name: workspace ? `${name} (${workspace})` : name,
        imageUrl: viewer?.avatarUrl
      }
    };
  }
});

export let auth = SlateAuth.create()
  .output(outputSchema)
  .addOauth(
    createLinearOauth({
      name: 'OAuth',
      key: 'oauth',
      scopes: [
        {
          title: 'Time Schedule',
          description: 'Allows creating and modifying time schedules.',
          scope: 'timeSchedule:write'
        },
        {
          title: 'Admin',
          description: 'Full access to admin-level endpoints.',
          scope: 'admin'
        }
      ]
    })
  )
  .addOauth({
    ...createLinearOauth({
      name: 'OAuth (as the app)',
      key: 'oauth_app',
      actor: 'app',
      scopes: [
        {
          title: 'Be Delegated Issues',
          description: 'Allows people to delegate issues to the app.',
          scope: 'app:assignable'
        },
        {
          title: 'Be Mentioned',
          description: 'Allows people to mention the app.',
          scope: 'app:mentionable'
        }
      ]
    }),
    // Linear keeps one installation per workspace, whose tokens its connections may share.
    syncTokensAcrossConnections: true
  })
  .addTokenAuth({
    type: 'auth.token',
    name: 'API Key',
    key: 'api_key',

    inputSchema: z.object({
      token: z
        .string()
        .describe('Personal API key from Linear Settings > Account > Security & Access')
    }),

    getOutput: async ctx => {
      return {
        output: {
          token: ctx.input.token
        }
      };
    },

    getProfile: async (ctx: any) => {
      let response = await linearApi.post(
        '/graphql',
        {
          query: `query { viewer { id name email displayName avatarUrl } }`
        },
        {
          headers: {
            Authorization: ctx.output.token,
            'Content-Type': 'application/json'
          }
        }
      );

      let viewer = response.data?.data?.viewer;

      return {
        profile: {
          id: viewer?.id,
          email: viewer?.email,
          name: viewer?.displayName || viewer?.name,
          imageUrl: viewer?.avatarUrl
        }
      };
    }
  });
