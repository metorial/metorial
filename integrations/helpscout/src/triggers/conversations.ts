import { randomBytes } from 'node:crypto';
import { ServiceError } from '@lowerdeck/error';
import { SlateTrigger, skipWebhook, triggerGroup, verifyHmacSignature } from 'slates';
import { z } from 'zod';
import { HelpScoutClient } from '../lib/client';
import { helpscoutServiceError } from '../lib/errors';
import { spec } from '../spec';

const id = z.number().int().positive();
const timestamp = z.string().datetime({ offset: true });
const inbox = z.object({ id, name: z.string().min(1), createdAt: timestamp });
const page = z.object({ number: id, totalPages: z.number().int().nonnegative() });
const target = inbox.pick({ id: true, createdAt: true });
const httpsUrl = z
  .string()
  .url()
  .refine(value => {
    const parsed = new URL(value);
    return (
      parsed.protocol === 'https:' && !parsed.username && !parsed.password && !parsed.hash
    );
  });
const registration = target.extend({
  hookId: id,
  url: httpsUrl,
  secret: z.string().regex(/^[a-f0-9]{40}$/)
});
const hook = z.object({
  id,
  url: z.string(),
  mailboxIds: z.array(id),
  state: z.string(),
  events: z.array(z.string()),
  notification: z.boolean(),
  payloadVersion: z.string()
});
// Help Scout leaves out `_embedded` when a list is empty.
// https://github.com/helpscout/helpscout-api-php/blob/master/tests/Payloads/WebhookPayloads.php
const webhookPage = z.object({
  page,
  _embedded: z.object({ webhooks: z.array(z.object({ id })) }).optional()
});
const inboxPage = z.object({
  page,
  _embedded: z.object({ mailboxes: z.array(inbox) }).optional()
});
const byTarget = (value: z.infer<typeof target>) => `helpscout:${value.id}:${value.createdAt}`;
const maxPages = 20;
const eventName = 'convo.created';
const conversation = z.object({
  id,
  mailboxId: id,
  number: id,
  subject: z.string(),
  status: z.string(),
  createdAt: timestamp
});
const event = conversation.extend({ event: z.literal(eventName), eventId: z.string().min(1) });
const output = conversation.omit({ id: true }).extend({ conversationId: id });

function parse<T>(schema: z.ZodType<T>, value: unknown, description: string) {
  const result = schema.safeParse(value);
  if (!result.success) throw helpscoutServiceError(`Invalid Help Scout ${description}.`);
  return result.data;
}

function status(error: unknown) {
  return error instanceof ServiceError ? error.data.upstreamStatus : undefined;
}

async function assertInbox(client: HelpScoutClient, saved: z.infer<typeof target>) {
  const current = parse(inbox, await client.getMailbox(saved.id), 'inbox');
  if (byTarget(current) !== byTarget(saved)) {
    throw helpscoutServiceError('The Help Scout inbox identity changed.');
  }
}

async function assertHookAbsent(client: HelpScoutClient, hookId: number) {
  for (let number = 1; number <= maxPages; number++) {
    const list = parse(webhookPage, await client.listWebhooks(number), 'webhook list');
    if (
      list.page.number !== number ||
      list._embedded?.webhooks.some(thrown => thrown.id === hookId)
    ) {
      break;
    }
    if (number >= list.page.totalPages) return;
  }
  throw helpscoutServiceError('Could not confirm removal of the Help Scout webhook.');
}

// https://developer.helpscout.com/webhooks/
// https://developer.helpscout.com/mailbox-api/endpoints/webhooks/create/
export const conversationEvents = triggerGroup(spec, {
  key: 'conversation_events',
  name: 'Conversation Events',
  description: 'Watch new conversations in your Help Scout inboxes.',
  eventSchema: event
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        const number =
          ctx.input.pageToken === null
            ? 1
            : parse(
                z.object({ page: id.max(maxPages) }),
                ctx.input.pageToken,
                'inbox page token'
              ).page;
        const client = new HelpScoutClient(ctx.auth.token);
        if (number === 1) {
          try {
            await client.listWebhooks(1);
          } catch (error) {
            if (status(error) === 403 || status(error) === 404) {
              return { targets: [], nextPageToken: null, isPartial: true };
            }
            throw error;
          }
        }
        const list = parse(
          inboxPage,
          await client.listMailboxes({ page: number }),
          'inbox list'
        );
        if (list.page.number !== number)
          throw helpscoutServiceError('Unexpected Help Scout inbox page.');
        const hasMore = number < list.page.totalPages;
        const isPartial = hasMore && number === maxPages;
        if (isPartial) ctx.warn('helpscout_inbox_discovery_limit');
        return {
          targets: [
            ...new Map((list._embedded?.mailboxes ?? []).map(item => [item.id, item])).values()
          ].map(item => ({
            webhookTargetIdentifier: byTarget(item),
            webhookTargetPayload: { id: item.id, createdAt: item.createdAt },
            targetOwnership: 'multi_user' as const,
            name: item.name,
            metadata: { mailboxId: item.id }
          })),
          nextPageToken: hasMore && !isPartial ? { page: number + 1 } : null,
          isPartial
        };
      },
      webhookRegister: async ctx => {
        const saved = parse(target, ctx.input.webhookTargetPayload, 'inbox target');
        if (byTarget(saved) !== ctx.input.webhookTargetIdentifier) {
          throw helpscoutServiceError(
            'The Help Scout inbox does not match the selected target.'
          );
        }
        const url = parse(httpsUrl, ctx.input.webhookUrl, 'webhook URL');
        const client = new HelpScoutClient(ctx.auth.token);
        await assertInbox(client, saved);
        const secret = randomBytes(20).toString('hex');
        const rawId = await client.createConversationWebhook(url, saved.id, secret);
        const hookId = parse(
          id,
          rawId && /^\d+$/.test(rawId) ? Number(rawId) : undefined,
          'webhook ID'
        );
        try {
          const created = parse(hook, await client.getWebhook(hookId), 'webhook');
          if (
            created.id !== hookId ||
            created.url !== url ||
            created.state !== 'enabled' ||
            created.payloadVersion !== 'V3' ||
            created.notification ||
            created.events.length !== 1 ||
            created.events[0] !== eventName ||
            created.mailboxIds.length !== 1 ||
            created.mailboxIds[0] !== saved.id
          ) {
            throw helpscoutServiceError(
              'Help Scout did not create the requested inbox webhook.'
            );
          }
        } catch (error) {
          await client.deleteWebhook(hookId);
          throw error;
        }
        return {
          webhookRegistrationIdentifier: `${byTarget(saved)}:${hookId}`,
          webhookRegistrationPayload: { ...saved, hookId, url, secret }
        };
      },
      webhookUnregister: async ctx => {
        const saved = parse(
          registration,
          ctx.input.webhookRegistrationPayload,
          'saved webhook'
        );
        const client = new HelpScoutClient(ctx.auth.token);
        await assertInbox(client, saved);
        try {
          const current = parse(hook, await client.getWebhook(saved.hookId), 'webhook');
          if (
            current.id !== saved.hookId ||
            current.url !== saved.url ||
            current.mailboxIds.length !== 1 ||
            current.mailboxIds[0] !== saved.id
          ) {
            throw helpscoutServiceError(
              'The Help Scout webhook no longer matches the saved inbox and URL.'
            );
          }
          await client.deleteWebhook(saved.hookId);
        } catch (error) {
          if (status(error) !== 404) throw error;
          await assertHookAbsent(client, saved.hookId);
        }
      }
    },
    process: async ctx => {
      const { request, webhookRegistrationPayload } = ctx.input;
      const skip = (reason: string, status: number, headers?: Record<string, string>) => {
        ctx.warn(`helpscout_webhook_${reason}`);
        return skipWebhook(`helpscout_webhook_${reason}`, { status, headers });
      };
      const saved = registration.safeParse(webhookRegistrationPayload);
      if (!saved.success) return skip('registration_invalid', 500);
      if (request.method !== 'POST') return skip('method_invalid', 405, { Allow: 'POST' });
      const raw = new Uint8Array(await request.arrayBuffer());
      const signature = request.headers.get('x-helpscout-signature');
      if (
        !signature ||
        !/^[A-Za-z0-9+/]{27}=$/.test(signature) ||
        !verifyHmacSignature({
          secret: saved.data.secret,
          payload: raw,
          signature,
          algorithm: 'sha1',
          digest: 'base64'
        })
      ) {
        return skip('signature_invalid', 401);
      }
      // Help Scout signs only the body. The per-webhook secret is issued only
      // to the registration for this one inbox and this one event.
      if (request.headers.get('x-helpscout-event') !== eventName)
        return skip('event_unsupported', 200);
      let payload: unknown;
      try {
        payload = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        return skip('json_invalid', 400);
      }
      const parsed = conversation.safeParse(payload);
      if (!parsed.success) return skip('payload_invalid', 400);
      if (parsed.data.mailboxId !== saved.data.id) return skip('inbox_mismatch', 403);
      const eventId = `${byTarget(saved.data)}:${eventName}:${parsed.data.id}`;
      return {
        // Automatic webhooks route by the verified registration, not matchers.
        events: [
          {
            payload: { ...parsed.data, event: eventName, eventId },
            matchers: [],
            idempotencyKey: eventId
          }
        ],
        response: { status: 200 }
      };
    }
  })
  .routingMatchers(async () => [])
  .build();

export const conversationCreated = SlateTrigger.create(spec, {
  key: 'conversation_created',
  name: 'Conversation Created',
  description: 'Runs when Help Scout creates a conversation in an inbox.'
})
  .triggerGroup(conversationEvents)
  .input(event)
  .output(output)
  .eventAttributes(['mailboxId', 'conversationId', 'status'])
  .matches(value => event.safeParse(value).success)
  .map(async ({ input: { id: conversationId, event, eventId, ...details } }) => ({
    type: event,
    id: eventId,
    output: { conversationId, ...details }
  }))
  .build();
