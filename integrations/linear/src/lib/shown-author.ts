import { z } from 'zod';

/** Names whom the app writes for. Linear calls both fields the same. */
export let shownAuthorInputs = {
  createAsUser: z
    .string()
    .optional()
    .describe(
      'Name of whom the app writes for, shown as "Ada (via App)". Only for connections that act as the app.'
    ),
  displayIconUrl: z.string().optional().describe('Avatar URL for createAsUser')
};
