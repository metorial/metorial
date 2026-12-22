import { createApiServiceError, SlateAuth } from 'slates';
import { z } from 'zod';

export const senderPreviousSigningSecretSchema = z.object({
  secret: z.string().min(1),
  expiresAt: z.number().int().positive()
});

const signingOverlapMs = 10 * 60_000;

export let auth = SlateAuth.create()
  .output(
    z.object({
      token: z.string(),
      webhookSigningSecret: z.string().min(1).optional(),
      previousWebhookSigningSecret: senderPreviousSigningSecretSchema.optional()
    })
  )
  .addTokenAuth({
    type: 'auth.token',
    name: 'API Token',
    key: 'api_token',

    inputSchema: z.object({
      apiToken: z
        .string()
        .describe(
          'Your Sender.net API access token. Navigate to Settings > API access tokens in your Sender account to create one.'
        ),
      webhookSigningSecret: z
        .string()
        .trim()
        .min(1)
        .optional()
        .describe(
          'Required only for subscriber events on a paid plan. Copy the signing secret from Settings → Webhooks in the same Sender account.'
        ),
      previousWebhookSigningSecret: z
        .string()
        .trim()
        .min(1)
        .optional()
        .describe(
          'Optional previous Sender webhook signing secret, used during rotation only.'
        ),
      webhookSigningSecretRotatedAt: z.iso
        .datetime({ offset: true })
        .optional()
        .describe(
          'ISO 8601 time when the Sender webhook secret was rotated, including a time zone. Required with a previous secret.'
        )
    }),

    getOutput: async ctx => {
      if (!ctx.input.apiToken.trim()) {
        throw createApiServiceError('A Sender API access token is required.');
      }
      let {
        webhookSigningSecret,
        previousWebhookSigningSecret,
        webhookSigningSecretRotatedAt
      } = ctx.input;
      if (Boolean(previousWebhookSigningSecret) !== Boolean(webhookSigningSecretRotatedAt)) {
        throw createApiServiceError(
          'Provide both the previous Sender signing secret and its rotation time.'
        );
      }
      let previous: z.infer<typeof senderPreviousSigningSecretSchema> | undefined;
      if (previousWebhookSigningSecret && webhookSigningSecretRotatedAt) {
        let rotatedAt = Date.parse(webhookSigningSecretRotatedAt);
        if (!webhookSigningSecret || previousWebhookSigningSecret === webhookSigningSecret)
          throw createApiServiceError(
            'Enter distinct current and previous Sender signing secrets.'
          );
        if (!Number.isFinite(rotatedAt) || rotatedAt > Date.now())
          throw createApiServiceError(
            'The Sender signing secret rotation time must be in the past.'
          );
        let expiresAt = rotatedAt + signingOverlapMs;
        if (expiresAt > Date.now())
          previous = { secret: previousWebhookSigningSecret, expiresAt };
      }
      return {
        output: {
          token: ctx.input.apiToken,
          webhookSigningSecret,
          previousWebhookSigningSecret: previous
        }
      };
    }
  });
