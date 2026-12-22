import {
  createApiServiceError,
  SlateTrigger,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { CannyClient } from '../lib/client';
import { spec } from '../spec';

const postTypes = [
  'post.created',
  'post.edited',
  'post.deleted',
  'post.jira_issue_linked',
  'post.jira_issue_unlinked',
  'post.tag_added',
  'post.tag_removed',
  'post.status_changed'
] as const;
const postType = z.enum(postTypes);
const messageId = z
  .string()
  .min(1)
  .max(256)
  .regex(/^[!-~]+$/)
  .refine(value => !value.includes(','));
const base64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const boardId = z.string().min(1).max(256);
const signingSecret = z
  .string()
  .trim()
  .max(512)
  .refine(
    value => value.startsWith('whsec_') && value.length > 6 && base64.test(value.slice(6))
  )
  .describe('The workspace signing secret (whsec_…) from Settings > API & Webhooks.');
const setupConfig = z.object({
  signingSecret,
  apiKey: z
    .string()
    .trim()
    .min(1)
    .describe(
      'The API key from the same Canny workspace. Used to verify which boards the webhook may send.'
    )
});
const registration = z.object({
  signingSecret,
  boardIds: z.array(boardId).min(1)
});
const board = z.object({ id: boardId }).passthrough();
const envelope = z.object({
  type: z.string(),
  objectType: z.string(),
  created: z.iso.datetime({ offset: true }),
  object: z.record(z.string(), z.unknown())
});
const postEnvelope = envelope.extend({
  type: postType,
  objectType: z.literal('post'),
  object: z.object({ id: z.string().min(1), board }).passthrough()
});
const eventSchema = postEnvelope.extend({ deliveryId: messageId });
const outputSchema = z.object({
  postId: z.string(),
  boardId: z.string(),
  eventType: postType,
  occurredAt: z.iso.datetime({ offset: true }),
  post: postEnvelope.shape.object
});

async function listBoardIds(apiKey: string) {
  const data = await new CannyClient(apiKey).listBoards();
  const result = z.object({ boards: z.array(board) }).safeParse(data);
  if (!result.success) throw createApiServiceError('Canny returned an invalid board list.');
  return [...new Set(result.data.boards.map(item => item.id))];
}

const route = (boardId: string) => ({ boardId });

export const postEvents = triggerGroup(spec, {
  key: 'post_events',
  name: 'Post Events',
  eventSchema
})
  .webhook({
    manualRegistration: {
      userConfigSchema: setupConfig,
      fullConfigSchema: registration,
      setup: async ctx => ({
        webhookSetupDocument: [
          'Use a Canny admin with the Manage webhooks permission. Open **Settings > API & Webhooks**.',
          'Enter the API key and `whsec_` signing secret from the same Canny workspace. The API key is used to verify the current boards and is not retained with the webhook.',
          'If this is your first webhook and no signing secret exists yet, create a webhook in Canny with a receiver you control to reveal the secret. Do not send events to any receiver you do not control.',
          'Finish this setup **before saving or testing** the following URL in Canny:',
          `\`${ctx.input.webhookUrl}\``,
          'Set the URL on your Canny webhook and select the post events you want to receive. Repeat setup after creating new boards to include them.'
        ].join('\n\n'),
        partialWebhookRegistrationPayload: {}
      }),
      finish: async ctx => {
        const setup = setupConfig.safeParse(ctx.input.userWebhookRegistrationPayload);
        if (!setup.success)
          throw createApiServiceError(
            'Enter the Canny API key and a valid whsec_ signing secret from the same workspace.'
          );
        // Pair the signing secret with boards confirmed by Canny's authenticated
        // API. Never trust a board list submitted by the setup caller.
        const boardIds = await listBoardIds(setup.data.apiKey);
        if (!boardIds.length)
          throw createApiServiceError('The Canny API key returned no boards to authorize.');
        return {
          webhookRegistrationPayload: { signingSecret: setup.data.signingSecret, boardIds }
        };
      }
    },
    process: async ctx => {
      const { request, webhookRegistrationPayload } = ctx.input;
      const reject = (reason: string, status: number, headers?: Record<string, string>) => {
        ctx.warn(`Canny webhook ignored: ${reason}.`);
        return skipWebhook(`canny_webhook_${reason}`, { status, headers, body: '' });
      };
      const saved = registration.safeParse(webhookRegistrationPayload);
      if (!saved.success) return reject('registration_invalid', 500);
      if (request.method !== 'POST') return reject('method_invalid', 405, { Allow: 'POST' });
      const id = messageId.safeParse(request.headers.get('webhook-id'));
      const timestamp = request.headers.get('webhook-timestamp') ?? '';
      const signatures = (request.headers.get('webhook-signature') ?? '').split(/ +/);
      const v1 = signatures.filter(value => /^v1,[A-Za-z0-9+/]{43}=$/.test(value));
      if (!id.success || !/^[1-9]\d{0,11}$/.test(timestamp) || !v1.length)
        return reject('signature_headers_invalid', 401);
      if (Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) > 300)
        return reject('timestamp_outside_window', 401);
      const raw = Buffer.from(await request.arrayBuffer());
      const payload = Buffer.concat([Buffer.from(`${id.data}.${timestamp}.`), raw]);
      const secret = Buffer.from(saved.data.signingSecret.slice(6), 'base64');
      if (
        !v1.some(signature =>
          verifyHmacSignature({ secret, payload, signature, digest: 'base64', prefix: 'v1,' })
        )
      )
        return reject('signature_invalid', 401);
      let json: unknown;
      try {
        json = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        return reject('json_invalid', 400);
      }
      const parsed = envelope.safeParse(json);
      if (!parsed.success) return reject('envelope_invalid', 400);
      if (!postType.safeParse(parsed.data.type).success)
        return reject('event_unsupported', 200);
      const event = postEnvelope.safeParse(json);
      if (!event.success) return reject('post_invalid', 400);
      const boardId = event.data.object.board.id;
      if (!saved.data.boardIds.includes(boardId)) return reject('board_not_authorized', 403);
      return {
        events: [
          {
            payload: { ...event.data, deliveryId: id.data },
            matchers: [route(boardId)],
            idempotencyKey: id.data
          }
        ],
        response: { status: 200, body: '' }
      };
    }
  })
  .routingMatchers(async ctx => (await listBoardIds(ctx.auth.token)).map(route))
  .build();

export const postChanged = SlateTrigger.create(spec, {
  key: 'post_changed',
  name: 'Post Changed',
  description:
    'A Canny post was created, edited, deleted, tagged, linked to Jira, or changed status.'
})
  .triggerGroup(postEvents)
  .input(eventSchema)
  .output(outputSchema)
  .eventAttributes(['postId', 'boardId', 'eventType'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input }) => ({
    id: input.deliveryId,
    type: input.type,
    output: {
      postId: input.object.id,
      boardId: input.object.board.id,
      eventType: input.type,
      occurredAt: input.created,
      post: input.object
    }
  }))
  .build();
