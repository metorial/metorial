import { randomBytes } from 'node:crypto';
import {
  parseWithServiceError,
  SlateTrigger,
  seenEntryKey,
  skipWebhook,
  timingSafeStringEqual,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { spec } from '../spec';

const userConfig = z.object({
  apiKey: z.string().trim().min(1).describe('The same secret API key the connection uses.'),
  securityToken: z.string().trim().min(1).describe('The security token of the webhook.')
});
const registration = z.object({
  securityToken: z.string().min(1),
  connection: z.string(),
  secret: z.string().min(32)
});
const geofenceTypes = [
  'user.entered_geofence',
  'user.exited_geofence',
  'user.dwelled_in_geofence'
];
const tripTypes = [
  'user.started_trip',
  'user.approaching_trip_destination',
  'user.arrived_at_trip_destination',
  'user.stopped_trip'
];
const eventSchema = z.looseObject({ _id: z.string().min(1), type: z.string().min(1) });
const bodySchema = z.object({
  event: z.unknown().optional(),
  events: z.array(z.unknown()).optional()
});
const matcher = (connection: string) => ({ connection });
const text = z.string().nullish().catch(undefined);
const record = z.looseObject({}).nullish().catch(undefined);

export const radarEvents = triggerGroup(spec, {
  key: 'location_events',
  name: 'Location Events',
  description: 'Geofence and trip events from a Radar project.',
  eventSchema
})
  .webhook({
    manualRegistration: {
      userConfigSchema: userConfig,
      fullConfigSchema: registration,
      async setup({ input }) {
        // Radar signs only the event ID, so the URL carries a secret too.
        const secret = randomBytes(32).toString('hex');
        const url = new URL(input.webhookUrl);
        url.searchParams.set('secret', secret);
        return {
          webhookSetupDocument: [
            '1. In the Radar dashboard, open **Integrations**, find **Webhooks** and click **New**.',
            `2. Choose the environment that matches your API key (Test or Live) and use this URL, keeping it private: \`${url.href}\``,
            '3. Create the webhook and copy its security token.',
            '4. Enter the security token and the API key of this connection to finish the setup. Deliveries sent before the setup is finished are rejected.',
            'If you replace the API key of the connection, set up the webhook again.'
          ].join('\n\n'),
          partialWebhookRegistrationPayload: { secret }
        };
      },
      async finish({ input }) {
        const { apiKey, securityToken } = parseWithServiceError(
          userConfig,
          input.userWebhookRegistrationPayload,
          'Enter the webhook security token and the Radar secret API key.'
        );
        return {
          webhookRegistrationPayload: parseWithServiceError(
            registration,
            {
              ...input.partialWebhookRegistrationPayload,
              securityToken,
              connection: seenEntryKey(apiKey)
            },
            'Start the Radar webhook setup again.'
          )
        };
      }
    },
    async process(ctx) {
      const { request, webhookRegistrationPayload } = ctx.input;
      const skip = (reason: string, status: number) => {
        const code = `radar_webhook_${reason}`;
        ctx.warn(code);
        return skipWebhook(code, { status, body: '' });
      };
      const saved = registration.safeParse(webhookRegistrationPayload);
      if (!saved.success) return skip('registration_invalid', 500);
      if (request.method !== 'POST') return skip('method_invalid', 405);
      if (
        !timingSafeStringEqual(
          saved.data.secret,
          new URL(request.url).searchParams.get('secret')
        )
      )
        return skip('secret_invalid', 401);
      const signingId = request.headers.get('x-radar-signing-id');
      const signature = request.headers.get('x-radar-signature');
      if (
        !signingId ||
        !signature ||
        !verifyHmacSignature({
          secret: saved.data.securityToken,
          signature,
          payload: signingId,
          algorithm: 'sha1',
          digest: 'hex'
        })
      )
        return skip('signature_invalid', 401);
      let json: unknown;
      try {
        json = await request.json();
      } catch {
        return skip('json_invalid', 400);
      }
      const body = bodySchema.safeParse(json);
      if (!body.success) return skip('envelope_invalid', 400);
      const rows = body.data.events ?? [body.data.event];
      // The signature covers only the signing ID, so it must match the first event.
      const first = eventSchema.safeParse(rows[0]);
      if (!first.success) return skip('event_unsupported', 200);
      if (first.data._id !== signingId) return skip('signing_id_mismatch', 401);
      const events = rows.flatMap(row => {
        const event = eventSchema.safeParse(row);
        if (!event.success || ![...geofenceTypes, ...tripTypes].includes(event.data.type))
          return [];
        return [
          {
            payload: event.data,
            matchers: [matcher(saved.data.connection)],
            idempotencyKey: event.data._id
          }
        ];
      });
      if (!events.length) return skip('event_unsupported', 200);
      return { events, response: { status: 200, body: '' } };
    }
  })
  .routingMatchers(async ({ auth }) => [matcher(seenEntryKey(auth.token))])
  .build();

const output = z.object({
  eventId: z.string(),
  eventType: z.string(),
  createdAt: z.string().optional(),
  live: z.boolean().optional(),
  userId: z.string().optional(),
  deviceId: z.string().optional(),
  geofenceId: z.string().optional(),
  geofenceExternalId: z.string().optional(),
  geofenceTag: z.string().optional(),
  geofenceDescription: z.string().optional(),
  tripId: z.string().optional(),
  tripExternalId: z.string().optional(),
  tripStatus: z.string().optional(),
  location: z.unknown().optional()
});

function toOutput(input: z.infer<typeof eventSchema>): z.infer<typeof output> {
  const value = (source: Record<string, unknown> | null | undefined, key: string) =>
    text.parse(source?.[key]) ?? undefined;
  const user = record.parse(input.user);
  const geofence = record.parse(input.geofence);
  const trip = record.parse(input.trip);
  return {
    eventId: input._id,
    eventType: input.type,
    createdAt: value(input, 'createdAt'),
    live: typeof input.live === 'boolean' ? input.live : undefined,
    userId: value(user, 'userId'),
    deviceId: value(user, 'deviceId'),
    geofenceId: value(geofence, '_id'),
    geofenceExternalId: value(geofence, 'externalId'),
    geofenceTag: value(geofence, 'tag'),
    geofenceDescription: value(geofence, 'description'),
    tripId: value(trip, '_id'),
    tripExternalId: value(trip, 'externalId'),
    tripStatus: value(trip, 'status'),
    location: input.location
  };
}

export const geofenceEvent = SlateTrigger.create(spec, {
  key: 'geofence_event',
  name: 'Geofence Event',
  description: 'A user entered, exited, or dwelled in a geofence.'
})
  .triggerGroup(radarEvents)
  .input(eventSchema)
  .output(output)
  .eventAttributes(['eventType', 'userId', 'geofenceExternalId', 'geofenceTag'])
  .matches(value => geofenceTypes.includes(eventSchema.safeParse(value).data?.type ?? ''))
  .map(async ({ input }) => ({ type: input.type, id: input._id, output: toOutput(input) }))
  .build();

export const tripEvent = SlateTrigger.create(spec, {
  key: 'trip_event',
  name: 'Trip Event',
  description:
    'A trip started, approached its destination, arrived at its destination, or stopped.'
})
  .triggerGroup(radarEvents)
  .input(eventSchema)
  .output(output)
  .eventAttributes(['eventType', 'userId', 'tripExternalId', 'tripStatus'])
  .matches(value => tripTypes.includes(eventSchema.safeParse(value).data?.type ?? ''))
  .map(async ({ input }) => ({ type: input.type, id: input._id, output: toOutput(input) }))
  .build();
