import { createHash, randomBytes } from 'node:crypto';
import { SlateTrigger, skipWebhook, timingSafeStringEqual, triggerGroup } from 'slates';
import { z } from 'zod';
import { ShippoClient, webhookIdSchema, type webhookSchema } from '../lib/client';
import { type Auth, authScheme, invalid, webhookErrorStatus } from '../lib/helpers';
import { spec } from '../spec';

const text = z.string().min(1);
const iso = z.string().datetime({ offset: true });
const secretSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const target = z.object({
  isTest: z.boolean(),
  credential: z.string().regex(/^[a-f0-9]{64}$/)
});
const registration = target.extend({
  hookId: webhookIdSchema,
  callbackUrl: z.string().url(),
  secret: secretSchema
});
const envelope = z.object({ event: text, test: z.boolean(), data: z.unknown() });
const transactionData = z.object({
  object_id: webhookIdSchema,
  object_created: iso,
  object_updated: iso,
  status: text,
  tracking_number: z.string().nullish(),
  tracking_status: z.string().nullish(),
  test: z.boolean().optional()
});
const trackingStatus = z.object({
  object_id: text.nullish(),
  object_updated: iso.nullish(),
  status: text,
  status_date: iso.nullish(),
  status_details: z.string().nullish(),
  location: z
    .object({
      city: z.string().nullish(),
      state: z.string().nullish(),
      zip: z.string().nullish(),
      country: z.string().nullish()
    })
    .nullish(),
  substatus: z
    .object({
      code: z.string().nullish(),
      text: z.string().nullish(),
      action_required: z.boolean().nullish()
    })
    .nullish()
});
const trackingEvent = z.object({
  event: z.literal('track_updated'),
  test: z.boolean(),
  data: z.object({
    carrier: text,
    tracking_number: text,
    tracking_status: trackingStatus,
    tracking_history: z.array(trackingStatus).nullish(),
    eta: iso.nullish(),
    transaction: z.string().nullish()
  })
});
const transactionEvent = z.object({
  event: z.enum(['transaction_created', 'transaction_updated']),
  test: z.boolean(),
  data: transactionData
});
const eventSchema = z.union([trackingEvent, transactionEvent]);
type Event = z.infer<typeof eventSchema>;
type Target = z.infer<typeof target>;

const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const targetId = (value: Target) => `${value.isTest ? 'test' : 'live'}:${value.credential}`;
const connection = (auth: Auth): Target | null => {
  if (authScheme(auth) !== 'ShippoToken') return null;
  const isTest = auth.token.startsWith('shippo_test_');
  if (!isTest && !auth.token.startsWith('shippo_live_')) return null;
  return { isTest, credential: hash(auth.token) };
};
const withToken = (callbackUrl: string, secret: string) => {
  const url = new URL(callbackUrl);
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.hash ||
    url.searchParams.has('token')
  )
    throw invalid(
      'Shippo needs an HTTPS callback URL without credentials, fragments or an existing token.'
    );
  url.searchParams.set('token', secret);
  if (url.href.length >= 200)
    throw invalid('Shippo callback URLs must be shorter than 200 characters.');
  return url.href;
};
const matchesHook = (hook: z.infer<typeof webhookSchema>, isTest: boolean, url: string) =>
  hook.is_test === isTest && hook.event === 'all' && new URL(hook.url).href === url;
const findHook = async (
  client: ShippoClient,
  matches: (hook: z.infer<typeof webhookSchema>) => boolean
) => {
  let next: string | undefined;
  const seen = new Set<string>();
  for (let i = 0; i < 20; i++) {
    const page = await client.listWebhooks(next);
    const match = page.results.find(matches);
    if (match || !page.next) return match;
    if (seen.has(page.next)) throw invalid('Shippo repeated a webhook list continuation.');
    seen.add(page.next);
    next = page.next;
  }
  throw invalid('Shippo webhook removal could not be verified within the list page limit.');
};
const eventId = (event: Event) => {
  const prefix = event.test ? 'test' : 'live';
  if (event.event === 'track_updated') {
    const data = event.data;
    const status = data.tracking_status;
    return `${prefix}:track:${hash(
      JSON.stringify([
        data.carrier,
        data.tracking_number,
        status.object_id ?? null,
        status.status,
        status.status_date ?? null,
        status.substatus?.code ?? null
      ])
    )}`;
  }
  const suffix =
    event.event === 'transaction_updated'
      ? `:${event.data.object_updated}:${event.data.status}:${event.data.tracking_status ?? ''}`
      : '';
  return `${prefix}:${event.event}:${event.data.object_id}${suffix}`;
};

export const shippingEvents = triggerGroup(spec, {
  key: 'shipping_events',
  name: 'Shipment and Label Events',
  eventSchema
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        if (ctx.input.pageToken != null) throw invalid('Invalid Shippo target page.');
        const bound = connection(ctx.auth);
        if (!bound) return { targets: [], nextPageToken: null };
        try {
          await new ShippoClient(ctx.auth).listWebhooks();
        } catch (error) {
          const status = webhookErrorStatus(error);
          if (status === 403 || status === 404) return { targets: [], nextPageToken: null };
          throw error;
        }
        return {
          targets: [
            {
              webhookTargetIdentifier: targetId(bound),
              webhookTargetPayload: bound,
              name: bound.isTest ? 'Shippo test events' : 'Shippo live events',
              metadata: { isTest: bound.isTest },
              targetOwnership: 'single_user' as const
            }
          ],
          nextPageToken: null
        };
      },
      webhookRegister: async ctx => {
        const bound = connection(ctx.auth);
        const requested = target.safeParse(ctx.input.webhookTargetPayload);
        if (
          !bound ||
          !requested.success ||
          targetId(bound) !== targetId(requested.data) ||
          targetId(bound) !== ctx.input.webhookTargetIdentifier
        )
          throw invalid('This Shippo target requires the matching test or live API token.');
        const callbackUrl = z.string().url().safeParse(ctx.input.webhookUrl);
        if (!callbackUrl.success) throw invalid('Invalid Shippo callback URL.');
        const secret = randomBytes(32).toString('base64url');
        const url = withToken(callbackUrl.data, secret);
        const client = new ShippoClient(ctx.auth);
        let hookId: string | undefined;
        try {
          const created = z
            .object({ object_id: webhookIdSchema })
            .safeParse(await client.createWebhook(url, bound.isTest));
          if (!created.success) throw invalid('Shippo did not return the new webhook ID.');
          hookId = created.data.object_id;
          const hook = await client.getWebhook(hookId);
          if (
            hook.object_id !== hookId ||
            !hook.active ||
            !matchesHook(hook, bound.isTest, url)
          )
            throw invalid('Shippo did not confirm the requested webhook configuration.');
        } catch (error) {
          try {
            hookId ??= (await findHook(client, hook => matchesHook(hook, bound.isTest, url)))
              ?.object_id;
            if (hookId) await client.deleteWebhook(hookId);
          } catch {
            throw invalid(
              'Shippo registration failed and webhook cleanup could not be confirmed.'
            );
          }
          throw error;
        }
        return {
          webhookRegistrationIdentifier: hookId,
          webhookRegistrationPayload: {
            ...bound,
            hookId,
            callbackUrl: callbackUrl.data,
            secret
          }
        };
      },
      webhookUnregister: async ctx => {
        const saved = registration.safeParse(ctx.input.webhookRegistrationPayload);
        const bound = connection(ctx.auth);
        if (!saved.success || !bound || saved.data.isTest !== bound.isTest)
          throw invalid('The saved Shippo webhook does not match this credential mode.');
        const { hookId, callbackUrl, secret, isTest } = saved.data;
        const client = new ShippoClient(ctx.auth);
        const url = withToken(callbackUrl, secret);
        let visible = saved.data.credential === bound.credential;
        try {
          const hook = await client.getWebhook(hookId);
          if (hook.object_id !== hookId || !matchesHook(hook, isTest, url))
            throw invalid('The Shippo webhook configuration changed; it was not deleted.');
          // For a replacement API token, only exact readback establishes account visibility.
          visible = true;
          await client.deleteWebhook(hookId);
        } catch (error) {
          if (
            !visible ||
            webhookErrorStatus(error) !== 404 ||
            (await findHook(client, hook => hook.object_id === hookId))
          )
            throw error;
        }
      }
    },
    process: async ctx => {
      const reject = (reason: string, status: number) => {
        ctx.warn({ message: 'Shippo webhook ignored.', reason });
        return skipWebhook(`shippo_webhook_${reason}`, { status, body: '' });
      };
      const saved = registration.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success) return reject('invalid_registration', 500);
      const request = ctx.input.request;
      if (request.method !== 'POST')
        return skipWebhook('shippo_webhook_method', {
          status: 405,
          headers: { Allow: 'POST' },
          body: ''
        });
      const tokens = new URL(request.url).searchParams.getAll('token');
      const [token] = tokens;
      if (tokens.length !== 1 || !token || !timingSafeStringEqual(token, saved.data.secret))
        return reject('token_invalid', 401);
      let payload: unknown;
      try {
        payload = JSON.parse(
          new TextDecoder('utf-8', { fatal: true }).decode(await request.arrayBuffer())
        );
      } catch {
        return reject('invalid_json', 400);
      }
      const parsed = envelope.safeParse(payload);
      if (!parsed.success) return reject('invalid_envelope', 400);
      if (parsed.data.test !== saved.data.isTest) return reject('mode_mismatch', 403);
      if (
        !['track_updated', 'transaction_created', 'transaction_updated'].includes(
          parsed.data.event
        )
      )
        return reject('unsupported_event', 200);
      if (
        parsed.data.event === 'track_updated' &&
        z.object({ tracking_status: z.null() }).safeParse(parsed.data.data).success
      )
        return reject('tracking_status_absent', 200);
      const event = eventSchema.safeParse(parsed.data);
      if (!event.success) return reject('invalid_event', 400);
      if (
        event.data.event !== 'track_updated' &&
        event.data.data.test !== undefined &&
        event.data.data.test !== saved.data.isTest
      )
        return reject('mode_mismatch', 403);
      return {
        // The per-hook URL token and mode bind the delivery to its automatic target.
        events: [{ payload: event.data, matchers: [], idempotencyKey: eventId(event.data) }],
        response: { status: 200, body: '' }
      };
    }
  })
  .routingMatchers(async () => []) // Automatic subscriptions route by registration.
  .build();

export const trackingUpdated = SlateTrigger.create(spec, {
  key: 'tracking_updated',
  name: 'Shipment Tracking Updated'
})
  .authMethods(['api_token'])
  .triggerGroup(shippingEvents)
  .input(trackingEvent)
  .output(
    z.object({
      carrier: text,
      trackingNumber: text,
      test: z.boolean(),
      transactionId: z.string().nullish(),
      eta: iso.nullish(),
      status: trackingStatus,
      history: z.array(trackingStatus).nullish()
    })
  )
  .eventAttributes(['carrier', 'trackingNumber', 'transactionId', 'test'])
  .matches(payload => trackingEvent.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: 'tracking.updated',
    id: eventId(input),
    output: {
      carrier: input.data.carrier,
      trackingNumber: input.data.tracking_number,
      test: input.test,
      transactionId: input.data.transaction,
      eta: input.data.eta,
      status: input.data.tracking_status,
      history: input.data.tracking_history
    }
  }))
  .build();

const labelTrigger = (kind: 'created' | 'updated', name: string) => {
  const event = `transaction_${kind}` as const;
  return SlateTrigger.create(spec, { key: event, name })
    .authMethods(['api_token'])
    .triggerGroup(shippingEvents)
    .input(transactionEvent)
    .output(
      z.object({
        transactionId: webhookIdSchema,
        createdAt: iso,
        updatedAt: iso,
        status: text,
        trackingNumber: z.string().nullish(),
        trackingStatus: z.string().nullish(),
        test: z.boolean()
      })
    )
    .eventAttributes(['transactionId', 'status', 'trackingNumber', 'test'])
    .matches(payload => {
      const parsed = transactionEvent.safeParse(payload);
      return parsed.success && parsed.data.event === event;
    })
    .map(async ({ input }) => ({
      type: `transaction.${kind}`,
      id: eventId(input),
      output: {
        transactionId: input.data.object_id,
        createdAt: input.data.object_created,
        updatedAt: input.data.object_updated,
        status: input.data.status,
        trackingNumber: input.data.tracking_number,
        trackingStatus: input.data.tracking_status,
        test: input.test
      }
    }))
    .build();
};

export const transactionCreated = labelTrigger('created', 'Label Transaction Created');
export const transactionUpdated = labelTrigger('updated', 'Label Transaction Updated');
