import { randomUUID } from 'node:crypto';
import {
  createApiServiceError,
  getUpstreamErrorStatus,
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  timingSafeStringEqual,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const id = z.number().int().positive().max(2147483647);
const target = z.object({ host: z.string().min(1), boardId: id });
const webhook = z.object({
  url: z.string().url(),
  is_enabled: z.union([z.literal(0), z.literal(1)]),
  board_id: id
});
const webhookId = z.object({ webhook_id: id });
const secret = z.string().min(1).max(1024);
const created = webhook.extend({ ...webhookId.shape, secret });
const registration = target.extend({
  hookId: id,
  url: z.string().url(),
  secret
});
const boardList = z.array(
  z.object({ board_id: id, name: z.string(), type: z.number().int() })
);
const page = z.object({ after: id, pages: z.number().int().min(1).max(9) });
const host = (auth: { subdomain: string; domain?: string }) =>
  `${auth.subdomain.trim().toLowerCase()}.${auth.domain ?? 'kanbanize.com'}`;
const targetId = (value: z.infer<typeof target>) => `${value.host}:${value.boardId}`;
const matchesHook = (hook: z.infer<typeof webhook>, boardId: number, url: string) =>
  hook.board_id === boardId && hook.url === url;

const card = {
  'Card created': 'card.created',
  'Card details changed': 'card.updated',
  'Card blocked': 'card.blocked',
  'Card unblocked': 'card.unblocked',
  'Card link created': 'card.link_created',
  'Card link removed': 'card.link_removed',
  'Card discarded': 'card.discarded',
  'Card restored': 'card.restored',
  'Card deleted': 'card.deleted',
  'Card moved': 'card.moved',
  'Card archived': 'card.archived',
  'Card is unarchived': 'card.unarchived'
} as const;
const comment = {
  'Comment created': 'comment.created',
  'Comment updated': 'comment.updated',
  'Comment deleted': 'comment.deleted'
} as const;
const subtask = {
  'Subtask created': 'subtask.created',
  'Subtask updated': 'subtask.updated',
  'Subtask deleted': 'subtask.deleted'
} as const;
const board = {
  'Board renamed': 'board.renamed',
  'Board archived': 'board.archived',
  'Board unarchived': 'board.unarchived',
  'Board deleted': 'board.deleted',
  'Board structure changed': 'board.structure_changed'
} as const;
const names = { ...card, ...comment, ...subtask, ...board };
const envelope = z.object({
  company: z.string().min(1),
  event: z.string().min(1),
  board_id: id,
  user_id: id,
  card_id: id.optional(),
  comment_id: id.optional(),
  subtask_id: id.optional()
});
const eventSchema = envelope
  .extend({ deliveryId: z.string().uuid() })
  .refine(
    value =>
      Object.hasOwn(names, value.event) &&
      (Object.hasOwn(board, value.event) || value.card_id !== undefined) &&
      (!Object.hasOwn(comment, value.event) || value.comment_id !== undefined) &&
      (!Object.hasOwn(subtask, value.event) || value.subtask_id !== undefined)
  );

function readPageToken(token: unknown) {
  if (token === null) return { after: 0, pages: 0 };
  if (typeof token !== 'string' || token.length > 64)
    throw createApiServiceError('Invalid Businessmap board page token.');
  let raw: unknown;
  try {
    raw = JSON.parse(token);
  } catch {
    throw createApiServiceError('Invalid Businessmap board page token.');
  }
  return parseWithServiceError(page, raw, 'Invalid Businessmap board page token.');
}

async function confirmsAbsent(client: Client, saved: z.infer<typeof registration>) {
  let hooks = parseWithServiceError(
    z.array(webhook.extend(webhookId.shape)),
    await client.listBoardWebhooks(saved.boardId),
    'Businessmap did not return a valid board webhook list.'
  );
  // Do not infer absence from an unauthorized or incorrectly scoped list.
  return hooks.every(
    hook => hook.board_id === saved.boardId && hook.webhook_id !== saved.hookId
  );
}

export let boardEvents = triggerGroup(spec, {
  key: 'board_events',
  name: 'Board Events',
  description:
    'Receive card, comment, subtask, and board changes from Businessmap Kanban boards.',
  eventSchema
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        let { after, pages } = readPageToken(ctx.input.pageToken);
        let boards = parseWithServiceError(
          boardList,
          await new Client(ctx.auth).listWebhookBoards(),
          'Businessmap did not return a valid board list.'
        );
        // The API returns one list. Page by board ID locally to bound registration discovery output.
        let selected = [
          ...new Map(
            boards
              .filter(item => item.type === 1 && item.board_id > after)
              .map(item => [item.board_id, item])
          ).values()
        ].sort((a, b) => a.board_id - b.board_id);
        let batch = selected.slice(0, 100);
        let more = selected.length > batch.length;
        let partial = more && pages === 9;
        if (partial) ctx.warn('businessmap_webhook_board_discovery_limit');
        return {
          targets: batch.map(item => {
            let payload = { host: host(ctx.auth), boardId: item.board_id };
            return {
              webhookTargetIdentifier: targetId(payload),
              webhookTargetPayload: payload,
              targetOwnership: 'multi_user',
              name: item.name || `Board ${item.board_id}`,
              metadata: { boardId: item.board_id }
            };
          }),
          nextPageToken:
            more && !partial
              ? JSON.stringify({ after: batch[batch.length - 1]!.board_id, pages: pages + 1 })
              : null,
          ...(partial ? { isPartial: true } : {})
        };
      },
      webhookRegister: async ctx => {
        let selected = parseWithServiceError(
          target,
          ctx.input.webhookTargetPayload,
          'Invalid Businessmap board target.'
        );
        if (
          selected.host !== host(ctx.auth) ||
          targetId(selected) !== ctx.input.webhookTargetIdentifier
        )
          throw createApiServiceError(
            'The Businessmap board does not match the saved target.'
          );
        let url = ctx.input.webhookUrl;
        let receiver = z.string().url().safeParse(url);
        if (
          !receiver.success ||
          !url.startsWith('https://') ||
          new URL(url).username ||
          new URL(url).password
        )
          throw createApiServiceError(
            'Businessmap webhook delivery requires an HTTPS URL without credentials.'
          );
        let client = new Client(ctx.auth);
        let boards = parseWithServiceError(
          boardList,
          await client.listWebhookBoards(selected.boardId),
          'Invalid Businessmap board response.'
        );
        if (!boards.some(item => item.board_id === selected.boardId && item.type === 1))
          throw createApiServiceError('The Businessmap Kanban board is no longer available.');
        let raw = await client.createBoardWebhook(selected.boardId, url);
        let assigned = parseWithServiceError(
          webhookId,
          raw,
          'Businessmap did not return an ID for the new webhook.'
        );
        let result = created.safeParse(raw);
        let verified = false;
        if (
          result.success &&
          result.data.is_enabled === 1 &&
          matchesHook(result.data, selected.boardId, url)
        ) {
          try {
            let readback = webhook.safeParse(
              await client.getBoardWebhook(assigned.webhook_id)
            );
            verified =
              readback.success &&
              readback.data.is_enabled === 1 &&
              matchesHook(readback.data, selected.boardId, url);
          } catch {
            // Readback failed: remove the newly created hook before reporting the failure.
          }
        }
        if (!result.success || !verified) {
          await client.deleteBoardWebhook(assigned.webhook_id);
          throw createApiServiceError(
            'Businessmap did not confirm the requested webhook configuration.'
          );
        }
        return {
          webhookRegistrationIdentifier: String(result.data.webhook_id),
          webhookRegistrationPayload: {
            ...selected,
            hookId: result.data.webhook_id,
            url,
            secret: result.data.secret
          }
        };
      },
      webhookUnregister: async ctx => {
        let saved = parseWithServiceError(
          registration,
          ctx.input.webhookRegistrationPayload,
          'Invalid saved Businessmap webhook.'
        );
        if (saved.host !== host(ctx.auth))
          throw createApiServiceError(
            'The connection does not belong to the saved Businessmap account.'
          );
        let client = new Client(ctx.auth);
        try {
          let hook = parseWithServiceError(
            webhook,
            await client.getBoardWebhook(saved.hookId),
            'Invalid Businessmap webhook response.'
          );
          if (!matchesHook(hook, saved.boardId, saved.url))
            throw createApiServiceError(
              'The current Businessmap webhook does not match the saved registration.'
            );
          await client.deleteBoardWebhook(saved.hookId);
        } catch (error) {
          if (getUpstreamErrorStatus(error) !== 404 || !(await confirmsAbsent(client, saved)))
            throw error;
        }
      }
    },
    process: async ctx => {
      let reject = (reason: string, status: number, headers?: Record<string, string>) => {
        let code = `businessmap_webhook_${reason}`;
        ctx.warn(code);
        return skipWebhook(code, { status, headers, body: '' });
      };
      let saved = registration.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success) return reject('registration_invalid', 500);
      let request = ctx.input.request;
      if (request.method !== 'POST') return reject('method_invalid', 405, { Allow: 'POST' });
      // Businessmap sends a per-hook bearer secret, not a body signature or timestamp.
      if (!timingSafeStringEqual(saved.data.secret, request.headers.get('x-kanbanize-secret')))
        return reject('secret_invalid', 401);
      let body: unknown;
      try {
        body = JSON.parse(
          new TextDecoder('utf-8', { fatal: true }).decode(await request.arrayBuffer())
        );
      } catch {
        return reject('json_invalid', 400);
      }
      // The provider does not publish payload types; accept numeric IDs sent as strings.
      if (body && typeof body === 'object')
        body = Object.fromEntries(
          Object.entries(body).map(([name, value]) => [
            name,
            name.endsWith('_id') && typeof value === 'string' && /^\d+$/.test(value)
              ? Number(value)
              : value
          ])
        );
      let parsed = envelope.safeParse(body);
      if (!parsed.success) return reject('envelope_invalid', 400);
      if (parsed.data.board_id !== saved.data.boardId) return reject('identity_mismatch', 403);
      if (!Object.hasOwn(names, parsed.data.event)) return reject('event_unsupported', 200);
      let event = eventSchema.safeParse({ ...parsed.data, deliveryId: randomUUID() });
      if (!event.success) return reject('event_invalid', 400);
      // The payload has no delivery ID or timestamp. Do not collapse distinct identical actions.
      return {
        events: [{ payload: event.data, matchers: [] }],
        response: { status: 200, body: '' }
      };
    }
  })
  // Automatic webhooks route by the verified board subscription, not by matchers.
  .routingMatchers(async () => [])
  .build();

const output = z.object({
  boardId: id,
  userId: id,
  company: z.string(),
  cardId: id.optional(),
  commentId: id.optional(),
  subtaskId: id.optional()
});

function activity(key: string, name: string, events: Record<string, string>) {
  return SlateTrigger.create(spec, { key, name })
    .triggerGroup(boardEvents)
    .input(eventSchema.refine(value => Object.hasOwn(events, value.event)))
    .output(output)
    .eventAttributes(['boardId', 'cardId', 'commentId', 'subtaskId'])
    .matches(payload => {
      let checked = eventSchema.safeParse(payload);
      return checked.success && Object.hasOwn(events, checked.data.event);
    })
    .map(async ({ input }) => ({
      type: names[input.event as keyof typeof names],
      id: input.deliveryId,
      output: {
        boardId: input.board_id,
        userId: input.user_id,
        company: input.company,
        cardId: input.card_id,
        commentId: input.comment_id,
        subtaskId: input.subtask_id
      }
    }))
    .build();
}

export let boardEventTriggers = [
  activity('card_changed', 'Card Changed', card),
  activity('comment_changed', 'Comment Changed', comment),
  activity('subtask_changed', 'Subtask Changed', subtask),
  activity('board_changed', 'Board Changed', board)
];
