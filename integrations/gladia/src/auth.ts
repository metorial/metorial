import { SlateAuth } from 'slates';
import { z } from 'zod';

const apiRegion = z.enum(['eu', 'us']);
export type GladiaApiRegion = z.infer<typeof apiRegion>;

export let auth = SlateAuth.create()
  .output(
    z.object({
      token: z.string(),
      apiRegion: apiRegion.optional()
    })
  )
  .addTokenAuth({
    type: 'auth.token',
    name: 'Gladia Classic API Key',
    key: 'api_key',
    inputSchema: z.object({
      token: z.string().min(1).describe('Existing Gladia Classic API key from app.gladia.io.')
    }),
    getOutput: async ctx => {
      return {
        output: {
          token: ctx.input.token
        }
      };
    }
  })
  .addTokenAuth({
    type: 'auth.token',
    name: 'Gladia Connect API Key',
    key: 'connect_api_key',
    inputSchema: z.object({
      token: z
        .string()
        .min(1)
        .describe('API key from your regional Gladia Connect workspace.'),
      apiRegion: apiRegion
        .meta({ title: 'Workspace Region' })
        .describe(
          'Select eu for Europe or us for the United States, as shown in Gladia Connect.'
        )
    }),
    getOutput: async ctx => ({ output: ctx.input })
  });
