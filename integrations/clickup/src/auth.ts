import { createAxios, SlateAuth } from 'slates';
import { z } from 'zod';
import { ClickUpClient } from './lib/client';
import { clickupApiError } from './lib/errors';

let axios = createAxios({
  baseURL: 'https://api.clickup.com/api/v2'
});

axios.interceptors.response.use(
  response => response,
  error => Promise.reject(clickupApiError(error))
);

let getProfile = async (token: string, authType: 'oauth' | 'personal_token') => {
  let user = await new ClickUpClient({ token, authType }).getCurrentUser();
  return {
    profile: {
      id: String(user.id),
      name: user.username,
      email: user.email,
      imageUrl: user.profilePicture
    }
  };
};

export let auth = SlateAuth.create()
  .output(
    z.object({
      token: z.string(),
      authType: z.enum(['oauth', 'personal_token']).optional()
    })
  )
  .addOauth({
    type: 'auth.oauth',
    name: 'OAuth',
    key: 'oauth',
    docs: [
      {
        type: 'docs.auth.oauth',
        name: 'OAuth documentation',
        url: 'https://developer.clickup.com/docs/authentication'
      }
    ],

    scopes: [],

    getAuthorizationUrl: async ctx => {
      let url = `https://app.clickup.com/api?client_id=${encodeURIComponent(ctx.clientId)}&redirect_uri=${encodeURIComponent(ctx.redirectUri)}&state=${encodeURIComponent(ctx.state)}`;
      return { url };
    },

    handleCallback: async ctx => {
      let response = await axios.post(
        'https://api.clickup.com/api/v2/oauth/token',
        {
          client_id: ctx.clientId,
          client_secret: ctx.clientSecret,
          code: ctx.code
        },
        { allowAbsoluteUrls: true }
      );

      return {
        output: {
          token: response.data.access_token,
          authType: 'oauth'
        }
      };
    },

    getProfile: (ctx: { output: { token: string } }) => getProfile(ctx.output.token, 'oauth')
  })
  .addTokenAuth({
    type: 'auth.token',
    name: 'Personal API Token',
    key: 'personal_token',

    inputSchema: z.object({
      token: z.string().describe('Personal API Token from ClickUp Settings > Apps')
    }),

    getOutput: async ctx => {
      return {
        output: {
          token: ctx.input.token,
          authType: 'personal_token'
        }
      };
    },

    getProfile: (ctx: { output: { token: string } }) =>
      getProfile(ctx.output.token, 'personal_token')
  });
