import { createAxios, normalizeOAuthTokenResponse, SlateAuth } from 'slates';
import { z } from 'zod';
import { huggingFaceApiError, huggingFaceServiceError } from './lib/errors';

let hfAxios = createAxios({
  baseURL: 'https://huggingface.co'
});

export const huggingFaceApiTokenMethod = 'api_token';
const oauthMethod = 'oauth' as const;

export let auth = SlateAuth.create()
  .output(
    z.object({
      token: z.string(),
      authMethod: z.enum([oauthMethod, huggingFaceApiTokenMethod]).optional(),
      refreshToken: z.string().optional(),
      expiresAt: z.string().optional()
    })
  )
  .addOauth({
    type: 'auth.oauth',
    name: 'OAuth',
    key: oauthMethod,

    scopes: [
      {
        title: 'OpenID',
        description: 'OpenID Connect identity',
        scope: 'openid'
      },
      {
        title: 'Profile',
        description: 'User profile information',
        scope: 'profile'
      },
      {
        title: 'Email',
        description: 'User email address',
        scope: 'email'
      },
      {
        title: 'Read Repos',
        description: 'Read access to repositories',
        scope: 'read-repos'
      },
      {
        title: 'Write Repos',
        description: 'Write access to repositories',
        scope: 'write-repos'
      },
      {
        title: 'Manage Repos',
        description: 'Manage repositories (create, delete, update settings)',
        scope: 'manage-repos'
      },
      {
        title: 'Read Collections',
        description: 'Read access to collections',
        scope: 'read-collections'
      },
      {
        title: 'Write Collections',
        description: 'Create, update, and delete collections',
        scope: 'write-collections'
      },
      {
        title: 'Write Discussions',
        description: 'Create and update discussions and pull requests',
        scope: 'write-discussions'
      },
      {
        title: 'Inference API',
        description: 'Make inference requests on behalf of the user',
        scope: 'inference-api'
      }
    ],

    getAuthorizationUrl: async ctx => {
      let params = new URLSearchParams({
        client_id: ctx.clientId,
        redirect_uri: ctx.redirectUri,
        response_type: 'code',
        state: ctx.state,
        scope: ctx.scopes.join(' ')
      });

      return {
        url: `https://huggingface.co/oauth/authorize?${params.toString()}`
      };
    },

    handleCallback: async ctx => {
      try {
        let response = await hfAxios.post(
          '/oauth/token',
          new URLSearchParams({
            grant_type: 'authorization_code',
            code: ctx.code,
            redirect_uri: ctx.redirectUri,
            client_id: ctx.clientId,
            client_secret: ctx.clientSecret
          }).toString(),
          {
            headers: {
              'Content-Type': 'application/x-www-form-urlencoded'
            }
          }
        );

        let tokens = normalizeOAuthTokenResponse(response.data, {
          providerLabel: 'Hugging Face',
          operation: 'token exchange'
        });

        return {
          output: {
            token: tokens.token,
            authMethod: oauthMethod,
            refreshToken: tokens.refreshToken,
            expiresAt: tokens.expiresAt
          }
        };
      } catch (error) {
        throw huggingFaceApiError(error, 'exchange OAuth code');
      }
    },

    handleTokenRefresh: async (ctx: {
      output: { token: string; refreshToken?: string; expiresAt?: string };
      clientId: string;
      clientSecret: string;
    }) => {
      let refreshToken = ctx.output.refreshToken;
      if (!refreshToken) {
        let expired =
          ctx.output.expiresAt !== undefined && Date.parse(ctx.output.expiresAt) <= Date.now();
        if (expired) {
          throw huggingFaceServiceError(
            'The Hugging Face OAuth access token has expired and no refresh token is available. Reconnect the Hugging Face account.'
          );
        }

        // Connections created without a refresh token keep their current access token.
        return {
          output: { ...ctx.output, authMethod: oauthMethod }
        };
      }

      try {
        let response = await hfAxios.post(
          '/oauth/token',
          new URLSearchParams({
            grant_type: 'refresh_token',
            refresh_token: refreshToken,
            client_id: ctx.clientId,
            client_secret: ctx.clientSecret
          }).toString(),
          {
            headers: {
              'Content-Type': 'application/x-www-form-urlencoded'
            }
          }
        );

        let tokens = normalizeOAuthTokenResponse(response.data, {
          providerLabel: 'Hugging Face',
          operation: 'token refresh',
          previousRefreshToken: refreshToken
        });

        return {
          output: {
            token: tokens.token,
            authMethod: oauthMethod,
            refreshToken: tokens.refreshToken,
            expiresAt: tokens.expiresAt
          }
        };
      } catch (error) {
        throw huggingFaceApiError(error, 'refresh OAuth token');
      }
    },

    getProfile: async (ctx: { output: { token: string }; input: any; scopes: string[] }) => {
      let response: any;
      try {
        response = await hfAxios.get('/api/whoami-v2', {
          headers: {
            Authorization: `Bearer ${ctx.output.token}`
          }
        });
      } catch (error) {
        throw huggingFaceApiError(error, 'load OAuth profile');
      }

      let data = response.data;

      return {
        profile: {
          id: data.id,
          name: data.fullname || data.name,
          email: data.email ?? undefined,
          imageUrl: data.avatarUrl ?? undefined,
          username: data.name
        }
      };
    }
  })
  .addTokenAuth({
    type: 'auth.token',
    name: 'API Token',
    key: huggingFaceApiTokenMethod,

    inputSchema: z.object({
      token: z.string().describe('Hugging Face User Access Token (starts with hf_)')
    }),

    getOutput: async ctx => {
      return {
        output: {
          token: ctx.input.token,
          authMethod: huggingFaceApiTokenMethod
        }
      };
    },

    getProfile: async (ctx: { output: { token: string }; input: { token: string } }) => {
      let response: any;
      try {
        response = await hfAxios.get('/api/whoami-v2', {
          headers: {
            Authorization: `Bearer ${ctx.output.token}`
          }
        });
      } catch (error) {
        throw huggingFaceApiError(error, 'load token profile');
      }

      let data = response.data;

      return {
        profile: {
          id: data.id,
          name: data.fullname || data.name,
          email: data.email ?? undefined,
          imageUrl: data.avatarUrl ?? undefined,
          username: data.name
        }
      };
    }
  });
