import { type KeyObject, verify, X509Certificate } from 'node:crypto';
import { crc32 } from 'node:zlib';
import { ServiceError } from '@lowerdeck/error';
import {
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  triggerGroup
} from '@slates/provider';
import { z } from 'zod';
import { PayPalClient } from '../lib/client';
import { paypalServiceError } from '../lib/errors';
import { spec } from '../spec';

const kind = 'PAYMENT.CAPTURE.COMPLETED';
const id = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const target = z.object({ clientId: id, environment: z.enum(['sandbox', 'production']) });
const registration = target.extend({ hookId: id });
const hook = z.object({
  id,
  url: z.string(),
  event_types: z.array(z.object({ name: z.string() }))
});
const hookList = z.object({ webhooks: z.array(hook) });
const output = z.object({
  eventId: id,
  captureId: id,
  orderId: id.optional(),
  paymentId: id.optional(),
  merchantId: id.optional(),
  occurredAt: z.iso.datetime({ offset: true }),
  environment: target.shape.environment,
  status: z.string(),
  amount: z.string(),
  currencyCode: z.string()
});
const envelope = z.object({ id, event_type: z.string() });
const legacyCapture = z.object({
  id,
  state: z.string().min(1).optional(),
  amount: z.object({ total: z.string().min(1), currency: z.string().regex(/^[A-Z]{3}$/) }),
  parent_payment: id.optional()
});
const modernCapture = z.object({
  id,
  status: z.string().min(1),
  amount: z.object({
    value: z.string().min(1),
    currency_code: z.string().regex(/^[A-Z]{3}$/)
  }),
  payee: z.object({ merchant_id: id.optional() }).optional(),
  supplementary_data: z
    .object({ related_ids: z.object({ order_id: id.optional() }).optional() })
    .optional()
});
const capture = envelope.extend({
  event_type: z.literal(kind),
  create_time: output.shape.occurredAt,
  resource: z.union([modernCapture, legacyCapture])
});
const event = output.extend({ type: z.literal(kind), appId: id });
const identity = (value: z.infer<typeof target>) => `${value.environment}:${value.clientId}`;
const eventKey = (value: z.infer<typeof event>) =>
  `${value.environment}:${value.appId}:${value.eventId}`;
const authIdentity = (auth: { clientId: string; environment?: string }) =>
  parseWithServiceError(
    target,
    { clientId: auth.clientId, environment: auth.environment ?? 'production' },
    'Invalid PayPal application identity.'
  );
const connected = async (auth: ConstructorParameters<typeof PayPalClient>[0]) => {
  const client = new PayPalClient(auth);
  await client.refreshToken();
  return client;
};
const listHooks = async (client: PayPalClient) =>
  parseWithServiceError(
    hookList,
    await client.listWebhooks(),
    'PayPal returned an invalid webhook list.'
  ).webhooks;
const exactHook = (value: z.infer<typeof hook>, url: string) =>
  value.url === url && value.event_types.length === 1 && value.event_types[0]?.name === kind;
const upstreamStatus = (error: unknown) =>
  error instanceof ServiceError ? error.data.upstreamStatus : undefined;
const isCallbackUrl = (value: string) => {
  const url = URL.canParse(value) ? new URL(value) : null;
  return (
    url?.protocol === 'https:' && !url.port && !url.username && !url.password && !url.hash
  );
};
const certificateUrl = (
  value: string | null,
  environment: z.infer<typeof target>['environment']
) => {
  const url = value && URL.canParse(value) ? new URL(value) : null;
  if (
    !url ||
    url.protocol !== 'https:' ||
    url.port ||
    url.search ||
    url.hash ||
    url.username ||
    url.password
  )
    return null;
  const hosts =
    environment === 'sandbox'
      ? ['api.sandbox.paypal.com', 'api-m.sandbox.paypal.com']
      : ['api.paypal.com', 'api-m.paypal.com'];
  return hosts.includes(url.hostname) &&
    /^\/v1\/notifications\/certs\/CERT-[A-Za-z0-9-]{1,100}$/.test(url.pathname)
    ? url.href
    : null;
};
const certificateCacheSize = 32;
const certificateCacheMs = 5 * 60_000;
type SigningCertificate = {
  publicKey: KeyObject;
  fetchedAt: number;
  validFrom: number;
  validUntil: number;
  cacheUntil: number;
};
const verifiedCertificates = new Map<string, SigningCertificate>();

const responseCacheUntil = (headers: Headers, fetchedAt: number) => {
  const directives = (headers.get('cache-control') ?? '')
    .toLowerCase()
    .split(',')
    .map(d => d.trim());
  if (directives.some(d => /^(?:no-store|no-cache|private)(?:\s*=|$)/.test(d)))
    return fetchedAt;
  const expires = headers.get('expires');
  const date = headers.get('date');
  const age = headers.get('age') ?? '0';
  if (!/^\d+$/.test(age)) return fetchedAt;
  const ageMs = Math.max(Number(age) * 1000, date ? fetchedAt - Date.parse(date) : 0);
  let deadline = Math.min(
    fetchedAt + certificateCacheMs,
    expires ? Date.parse(expires) : Number.POSITIVE_INFINITY
  );
  for (const directive of directives) {
    if (!/^(?:s-maxage|max-age)\s*=/.test(directive)) continue;
    const maxAge = /^(?:s-maxage|max-age)\s*=\s*"?(\d+)"?$/.exec(directive)?.[1];
    if (maxAge === undefined) return fetchedAt;
    deadline = Math.min(deadline, fetchedAt + Number(maxAge) * 1000 - ageMs);
  }
  return Number.isFinite(deadline) ? deadline : fetchedAt;
};
const readBoundedCertificate = async (body: ReadableStream<Uint8Array>) => {
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return Buffer.concat(chunks).toString('utf8');
      bytes += value.byteLength;
      if (bytes > 16_384) return null;
      chunks.push(value);
    }
  } finally {
    await reader.cancel();
  }
};
const signingCertificate = async (url: string): Promise<SigningCertificate | null> => {
  const fetchedAt = Date.now();
  const cached = verifiedCertificates.get(url);
  if (cached && fetchedAt >= cached.fetchedAt && fetchedAt < cached.cacheUntil) return cached;
  verifiedCertificates.delete(url);
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(5000) });
  if (!response.ok || !response.body) return null;
  const pem = await readBoundedCertificate(response.body);
  if (!pem) return null;
  const { publicKey, validFrom: start, validTo: end } = new X509Certificate(pem);
  const validFrom = Date.parse(start);
  const validUntil = Date.parse(end);
  if (
    publicKey.asymmetricKeyType !== 'rsa' ||
    !Number.isFinite(validFrom) ||
    !Number.isFinite(validUntil) ||
    validFrom >= validUntil
  )
    return null;
  return {
    publicKey,
    fetchedAt,
    validFrom,
    validUntil,
    cacheUntil: Math.min(validUntil, responseCacheUntil(response.headers, fetchedAt))
  };
};
const rememberVerifiedCertificate = (url: string, cert: SigningCertificate, now: number) => {
  // Only successful verification populates the cache; a hit never renews its deadline.
  if (now < cert.fetchedAt || now >= cert.cacheUntil || verifiedCertificates.has(url)) return;
  if (verifiedCertificates.size >= certificateCacheSize) {
    const oldest = verifiedCertificates.keys().next();
    if (!oldest.done) verifiedCertificates.delete(oldest.value);
  }
  verifiedCertificates.set(url, cert);
};

export let captureEvents = triggerGroup(spec, {
  key: 'capture_events',
  name: 'Capture Events',
  description: 'Watch completed payment captures for a PayPal REST application.',
  eventSchema: event
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        if (ctx.input.pageToken !== null)
          throw paypalServiceError('Invalid PayPal webhook page token.');
        const app = authIdentity(ctx.auth);
        const client = await connected(ctx.auth);
        try {
          await listHooks(client);
        } catch (error) {
          if (upstreamStatus(error) === 403 || upstreamStatus(error) === 404)
            return { targets: [], nextPageToken: null };
          throw error;
        }
        return {
          targets: [
            {
              webhookTargetIdentifier: identity(app),
              webhookTargetPayload: app,
              name: `PayPal REST app (${app.environment})`,
              metadata: { environment: app.environment },
              targetOwnership: 'multi_user'
            }
          ],
          nextPageToken: null
        };
      },
      webhookRegister: async ctx => {
        const app = authIdentity(ctx.auth);
        const saved = target.safeParse(ctx.input.webhookTargetPayload);
        const url = ctx.input.webhookUrl;
        if (
          !saved.success ||
          identity(saved.data) !== identity(app) ||
          ctx.input.webhookTargetIdentifier !== identity(app)
        ) {
          throw paypalServiceError(
            'The PayPal REST app or environment no longer matches the webhook target.'
          );
        }
        if (!isCallbackUrl(url))
          throw paypalServiceError('PayPal requires an HTTPS webhook URL on port 443.');
        const client = await connected(ctx.auth);
        const [existing, ...others] = (await listHooks(client)).filter(
          item => item.url === url
        );
        if (existing) {
          if (others.length || !exactHook(existing, url)) {
            throw paypalServiceError(
              'An unexpected PayPal webhook already uses this callback URL.'
            );
          }
          return {
            webhookRegistrationIdentifier: existing.id,
            webhookRegistrationPayload: { ...app, hookId: existing.id }
          };
        }
        const created = await client.createWebhook({ url, eventTypes: [kind] });
        const accepted = hook.safeParse(created);
        if (!accepted.success || !exactHook(accepted.data, url)) {
          const createdId = id.safeParse(created?.id);
          if (createdId.success) await client.deleteWebhook(createdId.data);
          throw paypalServiceError('PayPal did not create the requested capture webhook.');
        }
        return {
          webhookRegistrationIdentifier: accepted.data.id,
          webhookRegistrationPayload: { ...app, hookId: accepted.data.id }
        };
      },
      webhookUnregister: async ctx => {
        const saved = parseWithServiceError(
          registration,
          ctx.input.webhookRegistrationPayload,
          'Invalid saved PayPal webhook.'
        );
        if (identity(saved) !== identity(authIdentity(ctx.auth))) {
          throw paypalServiceError(
            'The PayPal REST app or environment does not own this webhook.'
          );
        }
        const client = await connected(ctx.auth);
        try {
          await client.deleteWebhook(saved.hookId);
        } catch (error) {
          if (
            upstreamStatus(error) !== 404 ||
            (await listHooks(client)).some(item => item.id === saved.hookId)
          )
            throw error;
        }
      }
    },
    // https://developer.paypal.com/api/rest/webhooks/rest/#self-verification-method
    process: async ctx => {
      const reject = (reason: string, status: number, headers?: Record<string, string>) => {
        const code = `paypal_webhook_${reason}`;
        ctx.warn(code);
        return skipWebhook(code, { status, headers, body: '' });
      };
      const saved = registration.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success) return reject('invalid_registration', 500);
      const { request } = ctx.input;
      if (request.method !== 'POST') return reject('invalid_method', 405, { Allow: 'POST' });
      const transmission = request.headers.get('paypal-transmission-id');
      const timestamp = request.headers.get('paypal-transmission-time');
      const sig = request.headers.get('paypal-transmission-sig');
      const certUrl = certificateUrl(
        request.headers.get('paypal-cert-url'),
        saved.data.environment
      );
      if (
        !id.safeParse(transmission).success ||
        !timestamp ||
        !z.iso.datetime({ offset: true }).safeParse(timestamp).success ||
        !sig ||
        !/^[A-Za-z0-9+/]{300,1024}={0,2}$/.test(sig) ||
        !certUrl ||
        request.headers.get('paypal-auth-algo') !== 'SHA256withRSA'
      ) {
        return reject('invalid_signature_headers', 401);
      }
      const signedAt = Date.parse(timestamp);
      const age = Date.now() - signedAt;
      if (age < -300_000 || age > 3 * 86_400_000 + 300_000)
        return reject('stale_delivery', 401);
      const raw = new Uint8Array(await request.arrayBuffer());
      let cert: SigningCertificate | null;
      try {
        cert = await signingCertificate(certUrl);
      } catch {
        return { events: [], response: { status: 503, body: '' } };
      }
      if (!cert) return { events: [], response: { status: 503, body: '' } };
      const now = Date.now();
      if (
        now < cert.validFrom ||
        now >= cert.validUntil ||
        signedAt < cert.validFrom ||
        signedAt >= cert.validUntil
      ) {
        return reject('certificate_outside_validity', 401);
      }
      try {
        const signed = `${transmission}|${timestamp}|${saved.data.hookId}|${crc32(raw)}`;
        if (!verify('sha256', Buffer.from(signed), cert.publicKey, Buffer.from(sig, 'base64')))
          return reject('signature_invalid', 401);
      } catch {
        return reject('signature_invalid', 401);
      }
      rememberVerifiedCertificate(certUrl, cert, now);
      let body: unknown;
      try {
        body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        return reject('invalid_json', 400);
      }
      const header = envelope.safeParse(body);
      if (!header.success) return reject('invalid_event', 400);
      if (header.data.event_type !== kind) return reject('unsupported_event', 200);
      const parsed = capture.safeParse(body);
      if (!parsed.success) return reject('invalid_capture', 400);
      const { resource } = parsed.data;
      const payload: z.infer<typeof event> = {
        type: kind,
        appId: saved.data.clientId,
        environment: saved.data.environment,
        eventId: parsed.data.id,
        occurredAt: parsed.data.create_time,
        captureId: resource.id,
        ...('status' in resource
          ? {
              status: resource.status,
              orderId: resource.supplementary_data?.related_ids?.order_id,
              merchantId: resource.payee?.merchant_id,
              amount: resource.amount.value,
              currencyCode: resource.amount.currency_code
            }
          : {
              status: resource.state?.toUpperCase() ?? 'COMPLETED',
              paymentId: resource.parent_payment,
              amount: resource.amount.total,
              currencyCode: resource.amount.currency
            })
      };
      return {
        // Automatic groups route through the verified webhook subscription.
        events: [{ payload, idempotencyKey: eventKey(payload), matchers: [] }],
        response: { status: 200, body: '' }
      };
    }
  })
  .routingMatchers(async () => [])
  .build();

export let captureCompleted = SlateTrigger.create(spec, {
  key: 'capture_completed',
  name: 'Payment Capture Completed',
  description: 'A payment capture completed for the connected PayPal REST application.'
})
  .triggerGroup(captureEvents)
  .input(event)
  .output(output)
  .eventAttributes(['captureId', 'orderId', 'merchantId', 'environment'])
  .matches(value => event.safeParse(value).success)
  .map(async ({ input }) => {
    const { type, appId: _appId, ...data } = input;
    return { type, id: eventKey(input), output: data };
  })
  .build();
