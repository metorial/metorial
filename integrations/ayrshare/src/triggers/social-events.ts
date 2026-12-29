import { randomBytes } from 'node:crypto';
import {
  createApiServiceError,
  getUpstreamErrorStatus,
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const actions = ['scheduled', 'messages', 'comments'] as const;

const userSchema = z.looseObject({ refId: z.string().min(1), title: z.string().nullish() });
const hooksSchema = z.looseObject({ hasSecret: z.boolean().nullish() });
const targetSchema = z.object({ refId: z.string().min(1) });
const registrationSchema = z.object({
  refId: z.string().min(1),
  url: z.string().min(1),
  secret: z.string().min(1),
  actions: z.array(z.enum(actions)).min(1)
});
const eventSchema = z.looseObject({
  action: z.enum(actions),
  subAction: z.string().nullish(),
  id: z.string().nullish(),
  comment_id: z.string().nullish(),
  hookId: z.string().nullish(),
  refId: z.string().nullish(),
  platform: z.string().nullish(),
  status: z.string().nullish(),
  type: z.string().nullish(),
  message: z.unknown().optional(),
  text: z.string().nullish(),
  created: z.unknown().optional()
});

const targetIdentifier = (refId: string) => `ayrshare:profile:${refId}`;
const getUser = async (client: Client) =>
  parseWithServiceError(
    userSchema,
    await client.getUser(),
    'Ayrshare returned an invalid user profile.'
  );
const hookUrl = (hooks: Record<string, unknown>, action: string) => {
  let url = hooks[action];
  return typeof url === 'string' && url ? url : undefined;
};
const getHooks = async (client: Client) =>
  parseWithServiceError(
    hooksSchema,
    await client.getWebhooks(),
    'Ayrshare returned an invalid webhook list.'
  );

export let socialEvents = triggerGroup(spec, {
  key: 'social_events',
  name: 'Social Events',
  description:
    'Scheduled post results, direct messages and comments. Ayrshare allows one webhook per event type, so existing webhooks are never replaced.',
  eventSchema
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        if (ctx.input.pageToken !== null) {
          throw createApiServiceError('Unexpected Ayrshare page token.');
        }
        let user = await getUser(new Client({ ...ctx.auth, ...ctx.config }));
        return {
          targets: [
            {
              name: user.title || 'Ayrshare profile',
              webhookTargetIdentifier: targetIdentifier(user.refId),
              webhookTargetPayload: { refId: user.refId },
              metadata: { refId: user.refId },
              targetOwnership: 'single_user' as const
            }
          ],
          nextPageToken: null
        };
      },
      webhookRegister: async ctx => {
        let { refId } = parseWithServiceError(
          targetSchema,
          ctx.input.webhookTargetPayload,
          'Invalid Ayrshare profile target.'
        );
        if (ctx.input.webhookTargetIdentifier !== targetIdentifier(refId)) {
          throw createApiServiceError('Invalid Ayrshare profile target.');
        }
        let client = new Client({ ...ctx.auth, ...ctx.config });
        if ((await getUser(client)).refId !== refId) {
          throw createApiServiceError('The Ayrshare profile changed.');
        }
        let url = ctx.input.webhookUrl;
        let hooks = await getHooks(client);
        let taken = actions.filter(action => {
          let current = hookUrl(hooks, action);
          return current && current !== url;
        });
        let signedElsewhere =
          hooks.hasSecret &&
          Object.values(hooks).some(
            value => typeof value === 'string' && value.startsWith('https://') && value !== url
          );
        if (taken.length || signedElsewhere) {
          throw createApiServiceError(
            'This Ayrshare profile already has webhooks that would be replaced or would stop verifying. Remove them in the Ayrshare dashboard first.'
          );
        }

        let secret = randomBytes(32).toString('hex');
        let registered: (typeof actions)[number][] = [];
        let failure: unknown;
        for (let action of actions) {
          try {
            await client.registerWebhook({ action, url, secret });
            registered.push(action);
          } catch (error) {
            // Some event types need a paid plan or add-on.
            let status = getUpstreamErrorStatus(error);
            if (status !== undefined && ![200, 400, 402, 403].includes(status)) {
              for (let done of registered) {
                await client.unregisterWebhook({ action: done });
              }
              throw error;
            }
            failure = error;
          }
        }
        if (!registered.length) throw failure;
        return {
          webhookRegistrationIdentifier: refId,
          webhookRegistrationPayload: { refId, url, secret, actions: registered }
        };
      },
      webhookUnregister: async ctx => {
        let saved = parseWithServiceError(
          registrationSchema,
          ctx.input.webhookRegistrationPayload,
          'Invalid saved Ayrshare webhook registration.'
        );
        let client = new Client({ ...ctx.auth, ...ctx.config });
        if ((await getUser(client)).refId !== saved.refId) {
          throw createApiServiceError('The Ayrshare profile changed.');
        }
        let hooks = await getHooks(client);
        for (let action of saved.actions) {
          if (hookUrl(hooks, action) === saved.url) {
            await client.unregisterWebhook({ action });
          }
        }
      }
    },
    process: async ctx => {
      let saved = registrationSchema.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success) return skipWebhook('ayrshare_registration_invalid', { status: 500 });
      let { headers } = ctx.input.request;
      let raw = await ctx.input.request.text();
      let signatures = [
        headers.get('x-authorization-content-sha256') ?? '',
        ...(headers.get('x-authorization-content-sha256-v2') ?? '')
          .split(',')
          .map(part => part.trim().replace(/^v1=/, ''))
      ];
      let valid = signatures.some(signature =>
        verifyHmacSignature({
          signature,
          secret: saved.data.secret,
          payload: raw,
          digest: 'hex'
        })
      );
      if (!valid) return skipWebhook('ayrshare_signature_invalid', { status: 401 });
      let json: unknown;
      try {
        json = JSON.parse(raw);
      } catch {
        return skipWebhook('ayrshare_body_invalid', { status: 400 });
      }
      let stamp = z.looseObject({ timeStamp: z.number() }).safeParse(json);
      if (!stamp.success || Math.abs(Date.now() / 1000 - stamp.data.timeStamp) > 300) {
        return skipWebhook('ayrshare_signature_stale', { status: 401 });
      }
      let event = eventSchema.safeParse(json);
      if (!event.success) return skipWebhook('ayrshare_event_unsupported');
      let { action, subAction, status, hookId } = event.data;
      let itemId = event.data.id ?? event.data.comment_id;
      // Retries keep the same hookId.
      let key = hookId ?? (itemId ? `${itemId}:${subAction}:${status}` : undefined);
      if (!key) return skipWebhook('ayrshare_event_unidentified');
      return {
        events: [{ payload: event.data, idempotencyKey: `${action}:${key}`, matchers: [] }],
        response: { status: 200 }
      };
    }
  })
  .routingMatchers(async () => [])
  .build();

const eventId = (input: z.infer<typeof eventSchema>) =>
  input.id ?? input.comment_id ?? input.hookId ?? '';

export let scheduledPostProcessed = SlateTrigger.create(spec, {
  key: 'scheduled_post_processed',
  name: 'Scheduled Post Processed'
})
  .triggerGroup(socialEvents)
  .input(eventSchema)
  .output(
    z.object({
      postId: z.string(),
      status: z.string().nullable().describe('success, error or processing'),
      postResults: z.array(z.record(z.string(), z.unknown())),
      errors: z.array(z.unknown())
    })
  )
  .matches(payload => eventSchema.safeParse(payload).data?.action === 'scheduled')
  .map(async ({ input }) => {
    let extra = z
      .looseObject({
        postIds: z.array(z.record(z.string(), z.unknown())).nullish(),
        errors: z.array(z.unknown()).nullish()
      })
      .parse(input);
    return {
      type: 'post.processed',
      id: `${eventId(input)}:${input.subAction}:${input.status}`,
      output: {
        postId: eventId(input),
        status: input.status ?? null,
        postResults: extra.postIds ?? [],
        errors: extra.errors ?? []
      }
    };
  })
  .build();

export let messageReceived = SlateTrigger.create(spec, {
  key: 'message_received',
  name: 'Message Received'
})
  .triggerGroup(socialEvents)
  .input(eventSchema)
  .output(
    z.object({
      messageId: z.string(),
      platform: z.string().nullable(),
      message: z.string().nullable(),
      senderId: z.string().nullable(),
      conversationId: z.string().nullable()
    })
  )
  .matches(payload => {
    let input = eventSchema.safeParse(payload).data;
    // messageCreated also reports sent and deleted messages.
    // https://www.ayrshare.com/docs/apis/webhooks/actions#new-message-events
    return (
      input?.action === 'messages' &&
      input.subAction === 'messageCreated' &&
      input.type !== 'sent' &&
      input.type !== 'deleted'
    );
  })
  .map(async ({ input }) => ({
    type: 'message.received',
    id: eventId(input),
    output: {
      messageId: eventId(input),
      platform: input.platform ?? null,
      message: typeof input.message === 'string' ? input.message : null,
      senderId: typeof input.senderId === 'string' ? input.senderId : null,
      conversationId: typeof input.conversationId === 'string' ? input.conversationId : null
    }
  }))
  .build();

export let commentReceived = SlateTrigger.create(spec, {
  key: 'comment_received',
  name: 'Comment Received'
})
  .triggerGroup(socialEvents)
  .input(eventSchema)
  .output(
    z.object({
      commentId: z.string(),
      platform: z.string().nullable(),
      text: z.string().nullable(),
      postId: z.string().nullable().describe('Ayrshare post ID, when the post is known')
    })
  )
  .matches(payload => eventSchema.safeParse(payload).data?.action === 'comments')
  .map(async ({ input }) => ({
    type: 'comment.received',
    id: eventId(input),
    output: {
      commentId: eventId(input),
      platform: input.platform ?? null,
      text: input.text ?? (typeof input.message === 'string' ? input.message : null),
      postId: typeof input.postId === 'string' ? input.postId : null
    }
  }))
  .build();
