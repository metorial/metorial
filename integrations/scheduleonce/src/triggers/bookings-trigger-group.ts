import { createHash } from 'node:crypto';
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
import { bookingSchema, bookingTypes, envelopeSchema } from './event-schemas';

let fail = (message: string) =>
  createApiServiceError(message, { reason: 'scheduleonce_webhook_setup' });
let accountSchema = z.object({ accountEmail: z.string().email() });
let hookId = z.string().regex(/^WHK-[A-Za-z0-9]+$/);
let savedSchema = accountSchema.extend({ hookId, secret: z.string().min(1) });
let hookRefSchema = z
  .object({ id: hookId, name: z.string().min(1), url: z.string().url() })
  .passthrough();
let hookSchema = hookRefSchema.extend({
  object: z.literal('webhook'),
  api_version: z.literal('v2'),
  events: z.array(z.string()),
  secret: z.string().min(1)
});
let listSchema = z.object({ data: z.array(hookRefSchema), has_more: z.boolean() });
let eventNames = bookingTypes.map(([type]) => type);
let toleranceSeconds = 300;
// Keep even freshly signed retries inside the runtime's 24-hour deduplication
// lifetime. The signed envelope's creation_time is distinct from header t.
let maxEventAgeSeconds = 23 * 60 * 60;

let identity = async (client: Client) => {
  let { accountEmail } = await client.getAccountIdentity();
  if (!accountEmail || !accountSchema.shape.accountEmail.safeParse(accountEmail).success) {
    throw fail('OnceHub did not identify the account associated with this API key.');
  }
  return accountEmail.toLowerCase();
};

let listHooks = async (client: Client) => {
  let found: z.infer<typeof hookRefSchema>[] = [];
  let after: string | undefined;
  let seen = new Set<string>();
  for (let page = 0; page < 10; page++) {
    let result = parseWithServiceError(
      listSchema,
      await client.listWebhooks({ limit: 100, after }),
      'OnceHub returned an invalid webhook list.'
    );
    found.push(...result.data);
    if (!result.has_more) return found;
    after = result.data.at(-1)?.id;
    if (!after) throw fail('OnceHub returned a webhook page without the next cursor.');
    assertNewPageToken(seen, after, () => fail('OnceHub repeated a webhook cursor.'));
  }
  throw fail('Could not verify OnceHub webhooks within the listing limit.');
};

let rollbackCreate = async (
  client: Client,
  name: string,
  url: string,
  before: Set<string>
) => {
  let matches = (await listHooks(client)).filter(
    hook => hook.name === name && hook.url === url
  );
  let candidate = matches[0];
  if (matches.length === 1 && candidate && !before.has(candidate.id)) {
    await client.deleteWebhook(candidate.id);
  }
};

let matchesHook = (hook: z.infer<typeof hookSchema>, name: string, url: string) =>
  hook.name === name &&
  hook.url === url &&
  hook.events.length === eventNames.length &&
  eventNames.every(event => hook.events.includes(event));

export let bookings = triggerGroup(spec, {
  key: 'bookings',
  name: 'Booking Events',
  description: 'Receive notifications about the lifecycle of OnceHub bookings.',
  eventSchema: envelopeSchema
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        if (ctx.input.pageToken !== null) throw fail('Invalid OnceHub target page token.');
        let accountEmail = await identity(new Client({ token: ctx.auth.token }));
        return {
          targets: [
            {
              webhookTargetIdentifier: accountEmail,
              webhookTargetPayload: { accountEmail },
              targetOwnership: 'multi_user',
              name: 'OnceHub Account',
              metadata: {}
            }
          ],
          nextPageToken: null
        };
      },
      webhookRegister: async ctx => {
        let target = parseWithServiceError(
          accountSchema,
          ctx.input.webhookTargetPayload,
          'Invalid OnceHub webhook target.'
        );
        let url = parseWithServiceError(
          z.string().url(),
          ctx.input.webhookUrl,
          'Provide a valid OnceHub receive URL.'
        );
        let parsedUrl = new URL(url);
        if (
          parsedUrl.protocol !== 'https:' ||
          parsedUrl.username ||
          parsedUrl.password ||
          parsedUrl.hash
        ) {
          throw fail(
            'OnceHub requires an HTTPS receive URL without credentials or a fragment.'
          );
        }
        let client = new Client({ token: ctx.auth.token });
        if (
          target.accountEmail !== ctx.input.webhookTargetIdentifier ||
          (await identity(client)) !== target.accountEmail
        ) {
          throw fail('The connected OnceHub account does not match the webhook target.');
        }
        let name = `Booking events ${createHash('sha256').update(url).digest('hex').slice(0, 24)}`;
        let before = await listHooks(client);
        let candidates = before.filter(hook => hook.name === name);
        let hook: z.infer<typeof hookSchema>;
        if (candidates.length) {
          let existing = hookSchema.safeParse(candidates[0]);
          if (
            candidates.length !== 1 ||
            !existing.success ||
            !matchesHook(existing.data, name, url)
          ) {
            throw fail(
              'An incompatible OnceHub subscription already uses the generated name.'
            );
          }
          hook = existing.data;
        } else {
          let previousIds = new Set(before.map(hook => hook.id));
          let response: unknown;
          try {
            response = await client.createWebhook(name, url, eventNames);
          } catch (error) {
            let status = getUpstreamErrorStatus(error);
            if (status === undefined || status === 408 || status >= 500) {
              await rollbackCreate(client, name, url, previousIds);
            }
            throw error;
          }
          let created = hookSchema.safeParse(response);
          if (
            !created.success ||
            !matchesHook(created.data, name, url) ||
            previousIds.has(created.data.id)
          ) {
            // Only a new, exact name-and-URL match in an authorized list can be removed.
            await rollbackCreate(client, name, url, previousIds);
            throw fail('OnceHub did not confirm the requested webhook.');
          }
          hook = created.data;
        }
        return {
          webhookRegistrationIdentifier: hook.id,
          webhookRegistrationPayload: {
            accountEmail: target.accountEmail,
            hookId: hook.id,
            secret: hook.secret
          }
        };
      },
      webhookUnregister: async ctx => {
        let saved = parseWithServiceError(
          savedSchema,
          ctx.input.webhookRegistrationPayload,
          'Invalid saved OnceHub webhook.'
        );
        let client = new Client({ token: ctx.auth.token });
        if ((await identity(client)) !== saved.accountEmail) {
          throw fail('The connected OnceHub account does not own this webhook.');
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
        ctx.warn(`scheduleonce_webhook_${reason}`);
        return skipWebhook(`scheduleonce_webhook_${reason}`, {
          status,
          body: message,
          headers
        });
      };
      let saved = savedSchema.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success) return reject('registration_invalid', 500, 'Invalid saved webhook.');
      let { request } = ctx.input;
      if (request.method !== 'POST')
        return reject('method_invalid', 405, 'Use POST.', { allow: 'POST' });
      let header = request.headers.get('oncehub-signature');
      let match = header?.match(/^t=(\d{1,12}),s=([a-fA-F0-9]{64})$/);
      if (!match?.[1] || !match[2])
        return reject('signature_invalid', 401, 'Invalid OnceHub signature.');
      let [, timestamp, signature] = match;
      let bytes = new Uint8Array(await request.arrayBuffer());
      // The endpoint-specific key authenticates the registration; OnceHub's
      // signed envelope does not contain a subscription or account ID.
      if (
        !verifyHmacSignature({
          secret: saved.data.secret,
          payload: Buffer.concat([Buffer.from(`${timestamp}.`), bytes]),
          signature: signature.toLowerCase(),
          digest: 'hex'
        })
      )
        return reject('signature_invalid', 401, 'Invalid OnceHub signature.');
      let now = Date.now() / 1000;
      if (Math.abs(Math.floor(now) - Number(timestamp)) > toleranceSeconds) {
        return reject('timestamp_stale', 401, 'OnceHub signature timestamp is out of range.');
      }
      let body: unknown;
      try {
        body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
      } catch {
        return reject('body_invalid', 400, 'Invalid webhook JSON.');
      }
      let parsed = envelopeSchema.safeParse(body);
      if (!parsed.success)
        return reject('event_invalid', 400, 'Invalid OnceHub notification.');
      let event = parsed.data;
      if (!eventNames.some(type => type === event.type))
        return reject('event_unsupported', 200, '');
      let age = now - Date.parse(event.creation_time) / 1000;
      if (!Number.isFinite(age))
        return reject('event_invalid', 400, 'Invalid OnceHub notification time.');
      if (age > maxEventAgeSeconds || age < -toleranceSeconds) {
        return reject(
          'event_out_of_window',
          401,
          'OnceHub notification is out of the replay window.'
        );
      }
      if (!bookingSchema.safeParse(event.data).success)
        return reject('event_invalid', 400, 'Invalid OnceHub booking.');
      return {
        // Automatic routing uses the verified registration's subscriptions.
        events: [{ payload: event, matchers: [], idempotencyKey: event.id }],
        response: { status: 200 }
      };
    }
  })
  .routingMatchers(async () => [])
  .build();
