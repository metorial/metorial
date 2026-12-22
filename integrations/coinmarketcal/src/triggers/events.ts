import { createHash } from 'node:crypto';
import {
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { V2Client } from '../lib/v2-client';
import { spec } from '../spec';

const registrationConfig = z.object({
  signingSecret: z
    .string()
    .trim()
    .min(1)
    .max(1024)
    .describe('Signing secret for this endpoint from the CoinMarketCal developer dashboard.'),
  credentialFingerprint: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-f0-9]{64}$/)
    .describe('SHA-256 fingerprint of the connected V2 API key from the same workspace.')
});
const eventTypes = [
  [
    'events.created',
    'event_created',
    'Event Published',
    'Triggers when an event is first published.'
  ],
  [
    'events.updated',
    'event_updated',
    'Event Updated',
    'Triggers when an event is edited, unpublished, or republished.'
  ],
  [
    'events.cancelled',
    'event_cancelled',
    'Event Cancelled',
    'Triggers when an event is permanently removed.'
  ],
  [
    'events.high-impact',
    'high_impact_event',
    'High-Impact Event',
    'Triggers when an event reaches an impact score of 7.5 for the first time.'
  ]
] as const;
const eventTypeSchema = z.enum([
  'events.created',
  'events.updated',
  'events.cancelled',
  'events.high-impact'
]);
const coreSchema = z.object({
  id: z.string().min(1),
  slug: z.string().min(1),
  title: z.string().min(1)
});
const snapshotSchema = coreSchema
  .extend({
    confirmed: z.boolean().nullish(),
    date: z.string().min(1),
    // The V2 API sends an empty string for single-day events.
    dateEnd: z.string().nullish(),
    url: z.string().nullish(),
    impact: z.union([z.string(), z.number()]).nullish(),
    coins: z.array(
      z.object({ slug: z.string(), symbol: z.string(), name: z.string() }).passthrough()
    ),
    categories: z.array(z.string()).nullish()
  })
  .passthrough();
const deliverySchema = z.object({
  id: z.string().min(1).max(256),
  type: z.string(),
  apiVersion: z.literal('v2'),
  deliveredAt: z.iso.datetime({ offset: true }),
  data: z.unknown()
});
const eventSchema = deliverySchema.extend({
  type: eventTypeSchema,
  data: coreSchema.passthrough()
});
const outcomeSchema = z.object({
  deliveryId: z.string(),
  eventId: z.string(),
  slug: z.string(),
  title: z.string(),
  deliveredAt: z.string()
});
const fullOutcome = outcomeSchema.extend({ event: snapshotSchema });
const matcher = (credentialFingerprint: string) => ({ credentialFingerprint });
const retryWindowMs = 24 * 60 * 60 * 1000;
const clockSkewMs = 5 * 60 * 1000;
const reject = (reason: string, status: number) =>
  skipWebhook(`coinmarketcal_webhook_${reason}`, {
    status,
    body: '',
    ...(status === 405 && { headers: { Allow: 'POST' } })
  });

export let calendarEvents = triggerGroup(spec, {
  key: 'calendar_events',
  name: 'Crypto Calendar Events',
  description: 'Receives signed event changes from the CoinMarketCal calendar.',
  eventSchema
})
  .webhook({
    manualRegistration: {
      userConfigSchema: registrationConfig,
      fullConfigSchema: registrationConfig,
      setup: async ({ input }) => ({
        webhookSetupDocument: [
          'Use a CoinMarketCal Elite or Enterprise workspace.',
          'Restrict this webhook registration to the connected credential from that workspace.',
          'Open the Webhooks section of the CoinMarketCal developer dashboard. Create an endpoint, keep it paused while setting up, and copy its signing secret.',
          `Use this endpoint URL: \`${input.webhookUrl}\`.`,
          'Choose the events to receive: `events.created`, `events.updated`, `events.cancelled`, and `events.high-impact`.',
          [
            'Generate the fingerprint of the V2 API key used by the connection. In Bash or Zsh, run the line below, then paste the key at the hidden prompt and press Enter. Copy only the 64 hexadecimal characters printed by the command, not the key.',
            '```sh',
            'IFS= read -rs cmc_key; printf "\\n"; printf "%s" "$cmc_key" | shasum -a 256; unset cmc_key',
            '```'
          ].join('\n'),
          'Save the signing secret and key fingerprint here before enabling or testing the endpoint. Incoming requests are rejected until setup is complete.'
        ].join('\n\n'),
        partialWebhookRegistrationPayload: {}
      }),
      finish: async ({ input }) => ({
        webhookRegistrationPayload: parseWithServiceError(
          registrationConfig,
          {
            ...input.partialWebhookRegistrationPayload,
            ...input.userWebhookRegistrationPayload
          },
          'Enter the endpoint signing secret and the connected CoinMarketCal API key fingerprint.'
        )
      })
    },
    process: async ({ input }) => {
      const config = registrationConfig.safeParse(input.webhookRegistrationPayload);
      if (!config.success) return reject('invalid_registration', 500);
      const request = input.request;
      if (request.method !== 'POST') return reject('method_not_allowed', 405);
      const signature = request.headers.get('CMC-Signature');
      if (!signature || !/^sha256=[a-f0-9]{64}$/.test(signature))
        return reject('invalid_signature', 401);
      const body = new Uint8Array(await request.arrayBuffer());
      if (
        !verifyHmacSignature({
          secret: config.data.signingSecret,
          payload: body,
          digest: 'hex',
          prefix: 'sha256=',
          signature
        })
      )
        return reject('invalid_signature', 401);

      // The signed envelope has no endpoint or workspace ID. Its per-endpoint
      // secret is the authenticated registration identity.
      let raw: unknown;
      try {
        raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body));
      } catch {
        return reject('invalid_body', 400);
      }
      const delivery = deliverySchema.safeParse(raw);
      if (!delivery.success) return reject('invalid_envelope', 400);
      const age = Date.now() - Date.parse(delivery.data.deliveredAt);
      if (!Number.isFinite(age) || age < -clockSkewMs || age > retryWindowMs + clockSkewMs) {
        return reject('delivery_outside_freshness_window', 401);
      }
      const type = eventTypeSchema.safeParse(delivery.data.type);
      if (!type.success) return reject('unsupported_event', 200);
      const data = (type.data === 'events.cancelled' ? coreSchema : snapshotSchema).safeParse(
        delivery.data.data
      );
      if (!data.success) return reject('invalid_event', 400);
      return {
        events: [
          {
            payload: { ...delivery.data, type: type.data, data: data.data },
            matchers: [matcher(config.data.credentialFingerprint)],
            idempotencyKey: delivery.data.id
          }
        ],
        response: { status: 200, body: '' }
      };
    }
  })
  .routingMatchers(async ctx => {
    // The catalog is shared, but each endpoint belongs to a workspace. The
    // fingerprint explicitly binds it to the enrolled credential.
    const { tier } = await new V2Client(ctx.auth.token).getUsage();
    return ['elite', 'enterprise'].includes(tier.toLowerCase())
      ? [matcher(createHash('sha256').update(ctx.auth.token).digest('hex'))]
      : [];
  })
  .build();

export let calendarTriggers = eventTypes.map(([type, key, name, description]) =>
  SlateTrigger.create(spec, { key, name, description })
    .triggerGroup(calendarEvents)
    .input(eventSchema)
    .output<z.infer<typeof outcomeSchema>>(
      type === 'events.cancelled' ? outcomeSchema : fullOutcome
    )
    .eventAttributes(['eventId', 'slug'])
    .matches(payload => {
      const event = eventSchema.safeParse(payload);
      return (
        event.success &&
        event.data.type === type &&
        (type === 'events.cancelled' || snapshotSchema.safeParse(event.data.data).success)
      );
    })
    .map(async ({ input }) => ({
      type: input.type,
      id: input.id,
      output: {
        deliveryId: input.id,
        eventId: input.data.id,
        slug: input.data.slug,
        title: input.data.title,
        deliveredAt: input.deliveredAt,
        ...(type !== 'events.cancelled' && {
          event: parseWithServiceError(
            snapshotSchema,
            input.data,
            'The calendar event snapshot is invalid.'
          )
        })
      }
    }))
    .build()
);
