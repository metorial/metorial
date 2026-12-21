import { createAxios, SlateAuth } from 'slates';
import { z } from 'zod';
import { servicenowApiError, servicenowServiceError } from './lib/errors';

let normalizeInstanceName = (raw: string) => {
  let instanceName = String(raw ?? '').trim();
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(instanceName)) {
    throw servicenowServiceError(
      'ServiceNow instance name must contain only letters, numbers, and hyphens (e.g. "mycompany").'
    );
  }
  return instanceName;
};

export let auth = SlateAuth.create()
  .output(
    z.object({
      token: z.string(),
      refreshToken: z.string().optional(),
      expiresAt: z.string().optional(),
      instanceName: z.string()
    })
  )
  .addOauth({
    type: 'auth.oauth',
    name: 'OAuth 2.0',
    key: 'oauth',

    scopes: [
      {
        title: 'User Account',
        description: 'Access to user account information and preferences',
        scope: 'useraccount'
      }
    ],

    inputSchema: z.object({
      instanceName: z
        .string()
        .describe(
          'ServiceNow instance name (subdomain), e.g. "mycompany" for mycompany.service-now.com'
        )
    }),

    getAuthorizationUrl: async ctx => {
      let params = new URLSearchParams({
        response_type: 'code',
        client_id: ctx.clientId,
        redirect_uri: ctx.redirectUri,
        state: ctx.state
      });

      if (ctx.scopes.length > 0) {
        params.set('scope', ctx.scopes.join(' '));
      }

      let url = `https://${normalizeInstanceName(ctx.input.instanceName)}.service-now.com/oauth_auth.do?${params.toString()}`;

      return {
        url,
        input: ctx.input
      };
    },

    handleCallback: async ctx => {
      let instanceName = normalizeInstanceName(ctx.input.instanceName);
      let ax = createAxios({
        baseURL: `https://${instanceName}.service-now.com`
      });

      try {
        let response = await ax.post(
          '/oauth_token.do',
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

        let data = response.data;

        let expiresAt: string | undefined;
        if (data.expires_in) {
          expiresAt = new Date(Date.now() + data.expires_in * 1000).toISOString();
        }

        return {
          output: {
            token: data.access_token,
            refreshToken: data.refresh_token,
            expiresAt,
            instanceName
          },
          input: ctx.input
        };
      } catch (error) {
        throw servicenowApiError(error, 'OAuth callback');
      }
    },

    handleTokenRefresh: async (ctx: any) => {
      if (!ctx.output.refreshToken) {
        throw servicenowServiceError('No refresh token available');
      }

      let instanceName = normalizeInstanceName(ctx.output.instanceName);
      let ax = createAxios({
        baseURL: `https://${instanceName}.service-now.com`
      });

      try {
        let response = await ax.post(
          '/oauth_token.do',
          new URLSearchParams({
            grant_type: 'refresh_token',
            refresh_token: ctx.output.refreshToken,
            client_id: ctx.clientId,
            client_secret: ctx.clientSecret
          }).toString(),
          {
            headers: {
              'Content-Type': 'application/x-www-form-urlencoded'
            }
          }
        );

        let data = response.data;

        let expiresAt: string | undefined;
        if (data.expires_in) {
          expiresAt = new Date(Date.now() + data.expires_in * 1000).toISOString();
        }

        return {
          output: {
            token: data.access_token,
            refreshToken: data.refresh_token || ctx.output.refreshToken,
            expiresAt,
            instanceName
          },
          input: ctx.input
        };
      } catch (error) {
        throw servicenowApiError(error, 'OAuth token refresh');
      }
    },

    getProfile: async (ctx: any) => {
      let ax = createAxios({
        baseURL: `https://${normalizeInstanceName(ctx.output.instanceName)}.service-now.com`,
        headers: {
          Authorization: `Bearer ${ctx.output.token}`,
          Accept: 'application/json'
        }
      });

      try {
        let response = await ax.get('/api/now/table/sys_user', {
          params: {
            sysparm_query: 'user_name=javascript:gs.getUserName()',
            sysparm_limit: 1,
            sysparm_fields: 'sys_id,user_name,email,name,photo'
          }
        });

        let user = response.data?.result?.[0];

        return {
          profile: {
            id: user?.sys_id,
            email: user?.email,
            name: user?.name,
            imageUrl: user?.photo || undefined
          }
        };
      } catch (error) {
        throw servicenowApiError(error, 'get OAuth profile');
      }
    }
  })
  .addCustomAuth({
    type: 'auth.custom',
    name: 'Basic Authentication',
    key: 'basic_auth',

    inputSchema: z.object({
      instanceName: z
        .string()
        .describe(
          'ServiceNow instance name (subdomain), e.g. "mycompany" for mycompany.service-now.com'
        ),
      username: z.string().describe('ServiceNow username'),
      password: z.string().describe('ServiceNow password')
    }),

    getOutput: async ctx => {
      let basicToken = Buffer.from(`${ctx.input.username}:${ctx.input.password}`).toString(
        'base64'
      );

      return {
        output: {
          token: basicToken,
          instanceName: normalizeInstanceName(ctx.input.instanceName)
        }
      };
    },

    getProfile: async (ctx: any) => {
      let ax = createAxios({
        baseURL: `https://${normalizeInstanceName(ctx.output.instanceName)}.service-now.com`,
        headers: {
          Authorization: `Basic ${ctx.output.token}`,
          Accept: 'application/json'
        }
      });

      try {
        let response = await ax.get('/api/now/table/sys_user', {
          params: {
            sysparm_query: `user_name=${ctx.input.username}`,
            sysparm_limit: 1,
            sysparm_fields: 'sys_id,user_name,email,name,photo'
          }
        });

        let user = response.data?.result?.[0];

        return {
          profile: {
            id: user?.sys_id,
            email: user?.email,
            name: user?.name,
            imageUrl: user?.photo || undefined
          }
        };
      } catch (error) {
        throw servicenowApiError(error, 'get basic auth profile');
      }
    }
  });
