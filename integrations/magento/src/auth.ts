import { createAxios, SlateAuth } from 'slates';
import { z } from 'zod';
import { magentoApiError } from './lib/errors';

type AdminCredentials = { storeUrl: string; username: string; password: string };

// Magento does not return the lifetime of an admin token. The shorter default is 60 minutes.
// https://github.com/magento/magento2/blob/2.4-develop/app/code/Magento/JwtUserToken/etc/config.xml
let adminTokenLifetimeMs = 60 * 60 * 1000;

let loginAdmin = async (input: AdminCredentials) => {
  try {
    let axios = createAxios({
      baseURL: input.storeUrl.replace(/\/+$/, '')
    });

    let response = await axios.post('/rest/V1/integration/admin/token', {
      username: input.username,
      password: input.password
    });

    return {
      output: {
        token: response.data as string,
        expiresAt: new Date(Date.now() + adminTokenLifetimeMs).toISOString()
      }
    };
  } catch (error) {
    throw magentoApiError(error, 'authenticate admin credentials');
  }
};

export let auth = SlateAuth.create()
  .output(
    z.object({
      token: z.string(),
      expiresAt: z.string().optional()
    })
  )
  .addTokenAuth({
    type: 'auth.token',
    name: 'Access Token',
    key: 'access_token',

    inputSchema: z.object({
      token: z
        .string()
        .describe(
          'Integration access token generated in Magento Admin under System > Extensions > Integrations. The store must allow OAuth access tokens to be used as standalone Bearer tokens (Stores > Configuration > Services > OAuth > Consumer Settings), which is off by default.'
        )
    }),

    getOutput: async ctx => {
      return {
        output: {
          token: ctx.input.token
        }
      };
    }
  })
  .addCustomAuth({
    type: 'auth.custom',
    name: 'Admin Credentials',
    key: 'admin_credentials',

    inputSchema: z.object({
      storeUrl: z
        .string()
        .describe('Base URL of the Magento store (e.g. https://mystore.example.com)'),
      username: z.string().describe('Magento admin username'),
      password: z.string().describe('Magento admin password')
    }),

    getOutput: async ctx => await loginAdmin(ctx.input),
    handleTokenRefresh: async (ctx: { input: AdminCredentials }) => await loginAdmin(ctx.input)
  });
