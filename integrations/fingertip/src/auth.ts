import { SlateAuth } from 'slates';
import { z } from 'zod';
import { rejectFingertipOperation } from './lib/retirement';

export let auth = SlateAuth.create()
  .output(
    z.object({
      token: z.string()
    })
  )
  .addTokenAuth({
    type: 'auth.token',
    name: 'API Key (Retired)',
    key: 'api_key',
    inputSchema: z.object({
      apiKey: z
        .string()
        .describe(
          'Legacy Fingertip API key. Fingertip has closed; new connections are unavailable.'
        )
    }),
    getOutput: async () => rejectFingertipOperation()
  });
