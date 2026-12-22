import { z } from 'zod';

export const botIdentifier = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
export const botIdentity = z.object({ teamId: botIdentifier, botId: botIdentifier });
export const signingKey = z.string().min(1).max(512);
export const signingKeys = z
  .array(botIdentity.extend({ signingKey }))
  .max(25)
  .refine(keys => new Set(keys.map(key => targetIdentifier(key))).size === keys.length, {
    message: 'Provide only one signing key per DocsBot bot.'
  })
  .describe(
    'For signed bot events, copy each bot’s signing key from Configure → Webhooks. Find team and bot IDs with list_teams and list_bots.'
  );
export const targetIdentifier = (target: z.infer<typeof botIdentity>) =>
  `${target.teamId}:${target.botId}`;
