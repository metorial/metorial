import { createHash, randomBytes } from 'node:crypto';
import {
  createApiServiceError,
  getUpstreamErrorStatus,
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  timingSafeStringEqual,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { ManagementClient } from '../lib/client';
import { spec } from '../spec';

const uuid = z.string().regex(/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i);
const target = z.object({ environmentId: uuid });
const selection = z.object({
  environmentId: uuid.describe('Environment ID from Kontent.ai environment settings.')
});
const registration = target.extend({
  hookId: uuid,
  secret: z.string().regex(/^[\da-f]{64}$/)
});
const callbackUrl = z
  .string()
  .max(250)
  .refine(value => {
    try {
      let url = new URL(value);
      return url.protocol === 'https:' && !url.username && !url.password && !url.hash;
    } catch {
      return false;
    }
  });
const identity = (environmentId: string) => environmentId.toLowerCase();
const actions = ['published', 'unpublished', 'metadata_changed'] as const;
const configuration = {
  slot: 'published',
  events: 'specific',
  content_item: { enabled: true, actions: actions.map(action => ({ action })) }
};
const listedHook = z.looseObject({ id: uuid });
const listSchema = z.array(listedHook);
const hookDetails = listedHook.extend({
  name: z.string(),
  url: z.string(),
  secret: z.string(),
  enabled: z.literal(true),
  headers: z.array(z.unknown()).max(0).optional(),
  delivery_triggers: z.looseObject({
    slot: z.literal('published'),
    events: z.literal('specific'),
    content_item: z.looseObject({
      enabled: z.literal(true),
      actions: z.array(z.object({ action: z.enum(actions) })).length(actions.length),
      filters: z.record(z.string(), z.array(z.unknown()).max(0)).nullish()
    })
  })
});

// The webhook list is scoped to the immutable environment UUID. Unlike the
// environment-information endpoint, it need not grant project-wide access.
const readHooks = async (client: ManagementClient) =>
  parseWithServiceError(
    listSchema,
    await client.listDeliveryWebhooks(),
    'Kontent.ai returned an invalid webhook list.'
  );

const removeHook = async (client: ManagementClient, hookId: string) => {
  try {
    await client.deleteDeliveryWebhook(hookId);
  } catch (error) {
    if (getUpstreamErrorStatus(error) !== 404) throw error;
    let hooks = await readHooks(client);
    if (hooks.some(hook => identity(hook.id) === identity(hookId))) throw error;
  }
};

const selectedEnvironment = (value: unknown) =>
  identity(
    parseWithServiceError(selection, value, 'Select a Kontent.ai environment.').environmentId
  );

const contentSystem = z.looseObject({
  id: uuid,
  codename: z.string().optional(),
  language: z.string().optional(),
  collection: z.string().optional(),
  type: z.string().optional(),
  last_modified: z.string().optional()
});
const envelope = z.object({
  notifications: z.array(
    z.object({
      message: z.looseObject({
        environment_id: uuid,
        object_type: z.string().min(1),
        action: z.string().min(1),
        delivery_slot: z.string().min(1)
      }),
      data: z.looseObject({})
    })
  )
});
const eventSchema = z.object({
  eventId: z.string().regex(/^[a-f0-9]{64}:\d+$/),
  message: envelope.shape.notifications.element.shape.message.extend({
    object_type: z.literal('content_item'),
    action: z.enum(actions),
    delivery_slot: z.literal('published')
  }),
  data: z.looseObject({ system: contentSystem })
});
const output = z.object({
  environmentId: uuid,
  contentItemId: uuid,
  action: z.enum(actions),
  language: z.string().optional(),
  collection: z.string().optional(),
  system: contentSystem
});

export const publishing = triggerGroup(spec, {
  key: 'publishing',
  name: 'Published Content',
  description: 'Watch publication and metadata changes in one Kontent.ai environment.',
  eventSchema,
  selectionSchema: selection
})
  .webhook({
    autoRegistration: {
      async webhookTargetList(ctx) {
        if (ctx.input.pageToken !== null) {
          throw createApiServiceError(
            'Kontent.ai environment discovery does not use a page token.'
          );
        }
        let environmentId = selectedEnvironment(ctx.input.selection);
        let client = new ManagementClient({ token: ctx.auth.token, environmentId });
        try {
          await readHooks(client);
        } catch (error) {
          if ([403, 404].includes(getUpstreamErrorStatus(error) ?? 0)) {
            return { targets: [], nextPageToken: null };
          }
          throw error;
        }
        return {
          targets: [
            {
              webhookTargetIdentifier: environmentId,
              webhookTargetPayload: { environmentId },
              targetOwnership: 'multi_user',
              name: `Published content (${environmentId})`,
              metadata: { environmentId }
            }
          ],
          nextPageToken: null
        };
      },
      async webhookRegister(ctx) {
        let { environmentId } = parseWithServiceError(
          target,
          ctx.input.webhookTargetPayload,
          'Invalid Kontent.ai target.'
        );
        environmentId = identity(environmentId);
        if (
          ctx.input.webhookTargetIdentifier !== environmentId ||
          selectedEnvironment(ctx.input.selection) !== environmentId
        ) {
          throw createApiServiceError('The selected Kontent.ai environment changed.');
        }
        let url = parseWithServiceError(
          callbackUrl,
          ctx.input.webhookUrl,
          'A valid HTTPS callback URL is required.'
        );
        let client = new ManagementClient({ token: ctx.auth.token, environmentId });
        let existingIds = new Set((await readHooks(client)).map(hook => identity(hook.id)));
        let nonce = randomBytes(16).toString('hex');
        let name = `Published content ${nonce}`;
        let secret = randomBytes(32).toString('hex');
        let hasSecret = (hook: z.infer<typeof listedHook>) =>
          typeof hook.secret === 'string' && timingSafeStringEqual(secret, hook.secret);
        let owned = (hook: z.infer<typeof listedHook>) =>
          !existingIds.has(identity(hook.id)) && hook.name === name && hasSecret(hook);
        let matches = (value: unknown) => {
          let hook = hookDetails.safeParse(value);
          if (!hook.success || !owned(hook.data) || hook.data.url !== url) return false;
          let triggers = hook.data.delivery_triggers;
          for (let family of ['asset', 'content_type', 'language', 'taxonomy']) {
            let config = triggers[family];
            if (
              config != null &&
              !z.object({ enabled: z.literal(false) }).safeParse(config).success
            ) {
              return false;
            }
          }
          return (
            new Set(triggers.content_item.actions.map(entry => entry.action)).size ===
            actions.length
          );
        };
        let result = (hookId: string) => ({
          webhookRegistrationIdentifier: hookId,
          webhookRegistrationPayload: { environmentId, hookId, secret }
        });
        let response: unknown;
        let creationError: unknown;
        try {
          response = await client.createDeliveryWebhook({
            name,
            url,
            secret,
            enabled: true,
            delivery_triggers: configuration
          });
        } catch (error) {
          let status = getUpstreamErrorStatus(error);
          if (status && status < 500 && status !== 408 && status !== 409) throw error;
          creationError = error;
        }
        let created = listedHook.safeParse(response);
        if (created.success && matches(response)) return result(created.data.id);
        if (
          created.success &&
          !existingIds.has(identity(created.data.id)) &&
          (created.data.name === name || hasSecret(created.data))
        ) {
          // The successful POST supplied the new ID and echoed an attempt
          // marker. Compensate directly, even if listing is unavailable.
          await removeHook(client, created.data.id);
          throw createApiServiceError(
            'Kontent.ai did not confirm the requested webhook configuration.'
          );
        }

        // After an ambiguous POST we can only claim a listed hook with both
        // attempt markers. A matching URL alone does not establish ownership.
        let hooks = (await readHooks(client)).filter(owned);
        if (hooks.length === 1 && matches(hooks[0])) return result(hooks[0]!.id);
        for (let hook of hooks) await removeHook(client, hook.id);
        if (creationError) throw creationError;
        throw createApiServiceError(
          'Kontent.ai did not confirm the requested webhook configuration.'
        );
      },
      async webhookUnregister(ctx) {
        let saved = parseWithServiceError(
          registration,
          ctx.input.webhookRegistrationPayload,
          'Invalid saved Kontent.ai webhook.'
        );
        let environmentId = identity(saved.environmentId);
        let client = new ManagementClient({ token: ctx.auth.token, environmentId });
        await removeHook(client, saved.hookId);
      }
    },
    async process(ctx) {
      let reject = (reason: string, status: number, headers?: Record<string, string>) => {
        ctx.warn(`kontent_ai_webhook_${reason}`);
        return skipWebhook(`kontent_ai_webhook_${reason}`, { status, headers, body: '' });
      };
      let saved = registration.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success) return reject('invalid_registration', 500);
      let request = ctx.input.request;
      if (request.method !== 'POST') return reject('invalid_method', 405, { Allow: 'POST' });
      let signature = request.headers.get('x-kontent-ai-signature');
      if (!signature || !/^[A-Za-z0-9+/]{43}=$/.test(signature)) {
        return reject('invalid_signature_header', 401);
      }
      let body: Uint8Array;
      try {
        body = new Uint8Array(await request.arrayBuffer());
      } catch {
        return reject('invalid_body', 400);
      }
      if (
        !verifyHmacSignature({
          secret: saved.data.secret,
          payload: body,
          signature,
          digest: 'base64'
        })
      ) {
        return reject('invalid_signature', 401);
      }
      let decoded: unknown;
      try {
        decoded = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body));
      } catch {
        return reject('invalid_body', 400);
      }
      let parsed = envelope.safeParse(decoded);
      if (!parsed.success) return reject('invalid_envelope', 400);
      // The reserved request-id header is unsigned, and its stability across
      // retries is undocumented. Use the signed bytes and original position.
      let batchId = createHash('sha256').update(body).digest('hex');
      let events = [];
      for (let [index, notification] of parsed.data.notifications.entries()) {
        let message = notification.message;
        if (identity(message.environment_id) !== identity(saved.data.environmentId)) {
          return reject('environment_mismatch', 403);
        }
        if (message.delivery_slot !== 'published') return reject('slot_mismatch', 403);
        if (
          message.object_type !== 'content_item' ||
          !actions.some(action => action === message.action)
        ) {
          continue;
        }
        let event = eventSchema.safeParse({ ...notification, eventId: `${batchId}:${index}` });
        if (!event.success) return reject('invalid_content_item', 400);
        // Automatic groups route through the verified target subscription.
        events.push({
          payload: event.data,
          matchers: [],
          idempotencyKey: event.data.eventId
        });
      }
      if (!events.length) return reject('unsupported_event', 200);
      return { events, response: { status: 200, body: '' } };
    }
  })
  .routingMatchers(async () => [])
  .build();

export const publishingTriggers = (
  [
    ['published', 'content_item_published', 'Content Item Published'],
    ['unpublished', 'content_item_unpublished', 'Content Item Unpublished'],
    [
      'metadata_changed',
      'content_item_metadata_changed',
      'Published Content Item Metadata Changed'
    ]
  ] as const
).map(([action, key, name]) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(publishing)
    .input(eventSchema)
    .output(output)
    .eventAttributes(['environmentId', 'contentItemId', 'language', 'collection'])
    .matches(payload => {
      let parsed = eventSchema.safeParse(payload);
      return parsed.success && parsed.data.message.action === action;
    })
    .map(async ({ input }) => {
      let system = input.data.system;
      return {
        type: `content_item.${input.message.action}`,
        id: input.eventId,
        output: {
          environmentId: input.message.environment_id,
          contentItemId: system.id,
          action: input.message.action,
          language: system.language,
          collection: system.collection,
          system
        }
      };
    })
    .build()
);
