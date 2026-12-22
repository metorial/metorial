import {
  assertNewPageToken,
  createApiServiceError,
  getUpstreamErrorStatus,
  parseWithServiceError,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';
import {
  changedSchema,
  envelopeSchema,
  eventSchema,
  eventTypes,
  webhookVersion
} from './event-schemas';

let fail = (message: string) =>
  createApiServiceError(message, { reason: 'savvycal_webhook_setup' });
let accountSchema = z.object({ userId: z.string().min(1) });
let hookId = z.string().regex(/^wh_[A-Za-z0-9_-]+$/);
let savedSchema = accountSchema.extend({ hookId, secret: z.string().min(1) });
let hookRefSchema = z.object({ id: hookId, url: z.string().url() }).passthrough();
let activeHookSchema = hookRefSchema.extend({
  state: z.literal('active'),
  version: z.literal(webhookVersion),
  secret: z.string().min(1)
});
let listSchema = z.object({
  entries: z.array(hookRefSchema),
  metadata: z.object({ after: z.string().trim().min(1).nullable() })
});

let identity = async (client: Client) => {
  let user = await client.getMe();
  return parseWithServiceError(
    z.object({ id: z.string().min(1), display_name: z.string().nullish() }),
    user,
    'SavvyCal did not return a user identity.'
  );
};

let listHooks = async (client: Client) => {
  let found: z.infer<typeof hookRefSchema>[] = [];
  let after: string | undefined;
  let seen = new Set<string>();
  for (let page = 0; page < 10; page++) {
    let result = parseWithServiceError(
      listSchema,
      await client.listWebhooks({ limit: 100, after }),
      'SavvyCal returned an invalid webhook list.'
    );
    found.push(...result.entries);
    if (!result.metadata.after) return found;
    assertNewPageToken(seen, result.metadata.after, () =>
      fail('SavvyCal repeated a webhook cursor.')
    );
    after = result.metadata.after;
  }
  throw fail('Could not verify SavvyCal webhooks within the listing limit.');
};

let rollbackCreate = async (client: Client, url: string, before: Set<string>) => {
  let matches = (await listHooks(client)).filter(hook => hook.url === url);
  let candidate = matches[0];
  if (matches.length === 1 && candidate && !before.has(candidate.id)) {
    await client.deleteWebhook(candidate.id);
  }
};

export let events = triggerGroup(spec, {
  key: 'events',
  name: 'Scheduling Events',
  description: 'Receive notifications about the scheduling lifecycle of SavvyCal events.',
  eventSchema: envelopeSchema
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        if (ctx.input.pageToken !== null) throw fail('Invalid SavvyCal target page token.');
        let client = new Client({ token: ctx.auth.token });
        let user = await identity(client);
        return {
          targets: [
            {
              webhookTargetIdentifier: user.id,
              webhookTargetPayload: { userId: user.id },
              targetOwnership: 'single_user',
              name: user.display_name || 'SavvyCal Account',
              metadata: { userId: user.id }
            }
          ],
          nextPageToken: null
        };
      },
      webhookRegister: async ctx => {
        let target = parseWithServiceError(
          accountSchema,
          ctx.input.webhookTargetPayload,
          'Invalid SavvyCal webhook target.'
        );
        let url = parseWithServiceError(
          z.string().url(),
          ctx.input.webhookUrl,
          'SavvyCal requires a valid HTTPS receive URL.'
        );
        let parsedUrl = new URL(url);
        if (
          parsedUrl.protocol !== 'https:' ||
          parsedUrl.username ||
          parsedUrl.password ||
          parsedUrl.hash
        ) {
          throw fail(
            'SavvyCal requires an HTTPS receive URL without credentials or a fragment.'
          );
        }
        let client = new Client({ token: ctx.auth.token });
        if (
          target.userId !== ctx.input.webhookTargetIdentifier ||
          (await identity(client)).id !== target.userId
        ) {
          throw fail('The connected SavvyCal user does not match the webhook target.');
        }

        // The receive URL belongs to this registration. Reuse an exact active
        // match on a retry; never replace an existing hook or rotate its secret.
        let before = await listHooks(client);
        let candidates = before.filter(hook => hook.url === url);
        let hook: z.infer<typeof activeHookSchema>;
        if (candidates.length) {
          let existing = activeHookSchema.safeParse(candidates[0]);
          if (candidates.length !== 1 || !existing.success) {
            throw fail('The SavvyCal receive URL already has an incompatible webhook.');
          }
          hook = existing.data;
        } else {
          let previousIds = new Set(before.map(hook => hook.id));
          let response: unknown;
          try {
            response = await client.createWebhook({ url });
          } catch (error) {
            let status = getUpstreamErrorStatus(error);
            if (status === undefined || status === 408 || status >= 500) {
              await rollbackCreate(client, url, previousIds);
            }
            throw error;
          }
          let created = activeHookSchema.safeParse(response);
          if (
            !created.success ||
            created.data.url !== url ||
            previousIds.has(created.data.id)
          ) {
            // A malformed receipt may name someone else's hook or omit the ID.
            await rollbackCreate(client, url, previousIds);
            throw fail('SavvyCal did not confirm the requested webhook.');
          }
          hook = created.data;
        }
        return {
          webhookRegistrationIdentifier: hook.id,
          webhookRegistrationPayload: {
            userId: target.userId,
            hookId: hook.id,
            secret: hook.secret
          }
        };
      },
      webhookUnregister: async ctx => {
        let saved = parseWithServiceError(
          savedSchema,
          ctx.input.webhookRegistrationPayload,
          'Invalid saved SavvyCal webhook.'
        );
        let client = new Client({ token: ctx.auth.token });
        if ((await identity(client)).id !== saved.userId) {
          throw fail('The connected SavvyCal user does not own this webhook.');
        }
        try {
          await client.deleteWebhook(saved.hookId);
        } catch (error) {
          if (
            getUpstreamErrorStatus(error) !== 404 ||
            (await listHooks(client)).some(hook => hook.id === saved.hookId)
          )
            throw error;
        }
      }
    },
    process: async ctx => {
      let reject = (
        reason: string,
        status: number,
        message: string,
        headers?: Record<string, string>
      ) => {
        ctx.warn(`savvycal_webhook_${reason}`);
        return skipWebhook(`savvycal_webhook_${reason}`, { status, body: message, headers });
      };
      let saved = savedSchema.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success) return reject('registration_invalid', 500, 'Invalid saved webhook.');
      let { request } = ctx.input;
      if (request.method !== 'POST')
        return reject('method_invalid', 405, 'Use POST.', { allow: 'POST' });
      let signature = request.headers.get('x-savvycal-signature');
      if (!signature || !/^sha256=[a-fA-F0-9]{64}$/.test(signature)) {
        return reject('signature_invalid', 401, 'Invalid SavvyCal signature.');
      }
      let bytes = new Uint8Array(await request.arrayBuffer());
      if (
        !verifyHmacSignature({
          secret: saved.data.secret,
          payload: bytes,
          signature: signature.toLowerCase(),
          prefix: 'sha256=',
          digest: 'hex'
        })
      )
        return reject('signature_invalid', 401, 'Invalid SavvyCal signature.');
      if (request.headers.get('x-savvycal-webhook-id') !== saved.data.hookId) {
        return reject('hook_mismatch', 403, 'SavvyCal webhook ID does not match.');
      }
      // SavvyCal does not sign a delivery timestamp; retries can outlive a short replay window.
      let body: unknown;
      try {
        body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
      } catch {
        return reject('body_invalid', 400, 'Invalid webhook JSON.');
      }
      let envelope = envelopeSchema.safeParse(body);
      if (!envelope.success)
        return reject('event_invalid', 400, 'Invalid SavvyCal notification.');
      let event = envelope.data;
      if (event.type === 'webhook.test_payload')
        return { events: [], response: { status: 200 } };
      if (!eventTypes.some(([type]) => type === event.type)) {
        return reject('event_unsupported', 200, '');
      }
      let content = event.type === 'event.changed' ? changedSchema : eventSchema;
      if (!content.safeParse(event.payload).success)
        return reject('event_invalid', 400, 'Invalid SavvyCal event.');
      return {
        // Automatic routing uses the verified registration's subscriptions.
        events: [{ payload: event, matchers: [], idempotencyKey: event.id }],
        response: { status: 200 }
      };
    }
  })
  .routingMatchers(async () => [])
  .build();
