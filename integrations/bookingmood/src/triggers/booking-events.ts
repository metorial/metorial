import { randomBytes } from 'node:crypto';
import {
  createApiServiceError,
  getUpstreamErrorStatus,
  SlateTrigger,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { BookingmoodClient } from '../lib/client';
import { spec } from '../spec';

const uuid = z.uuid();
const targetSchema = z.object({ organizationId: uuid });
const registrationSchema = targetSchema.extend({
  webhookId: uuid,
  signingSecret: z.string().regex(/^[a-f0-9]{64}$/)
});
const organizationSchema = z.object({
  id: uuid,
  company_name: z.string().nullish(),
  name: z.record(z.string(), z.string()).nullish()
});
const hookIdentitySchema = z.object({ id: uuid });
const hookSchema = hookIdentitySchema.extend({
  organization_id: uuid,
  endpoint: z.string(),
  events: z.array(z.string()),
  signing_secret: z.string(),
  disabled_at: z.null()
});
const supportedEvents = ['bookings.created', 'bookings.updated'] as const;
const envelopeSchema = z.object({
  id: uuid,
  date: z.number().int().nonnegative(),
  event_type: z.string().min(1),
  payload: z.object({ new: z.unknown().optional(), old: z.unknown().optional() })
});
const bookingSchema = z.object({
  id: uuid,
  organization_id: uuid,
  creator_id: uuid.nullish(),
  site_id: uuid.nullish(),
  widget_id: uuid.nullish(),
  created_at: z.iso.datetime({ offset: true }).optional(),
  updated_at: z.iso.datetime({ offset: true }).optional(),
  confirmed_at: z.iso.datetime({ offset: true }).nullish(),
  currency: z.string().optional(),
  display_currency: z.string().nullish(),
  is_test: z.boolean().optional(),
  method: z.string().optional(),
  prices_hidden: z.boolean().optional(),
  reference: z.string().optional(),
  silent: z.boolean().optional()
});
const bookingEventSchema = envelopeSchema.extend({
  event_type: z.enum(supportedEvents),
  // Bookingmood's raw snapshots can include a guest bearer credential.
  payload: z.object({
    new: bookingSchema,
    old: bookingSchema.nullish()
  })
});
const outputSchema = z.object({
  bookingId: uuid,
  organizationId: uuid,
  occurredAt: z.number().int(),
  booking: bookingSchema,
  previousBooking: bookingSchema.nullable()
});

const targetIdentifier = (organizationId: string) => `organization:${organizationId}`;
const serviceError = (reason: string, message: string) =>
  createApiServiceError(message, { reason: `bookingmood_webhook_${reason}` });
const readOrganization = async (client: BookingmoodClient) => {
  const rows = z
    .array(organizationSchema)
    .max(1)
    .safeParse(await client.listOrganizations({ select: 'id,name,company_name', limit: 2 }));
  if (!rows.success)
    throw serviceError(
      'invalid_organization',
      'Bookingmood did not return a single API key organization.'
    );
  return rows.data[0];
};

const removeHook = async (
  client: BookingmoodClient,
  organizationId: string,
  hookId: string
) => {
  try {
    await client.deleteWebhook(hookId, organizationId);
  } catch (error) {
    if (getUpstreamErrorStatus(error) !== 404) throw error;
  }
  const remaining = z.array(hookIdentitySchema).safeParse(
    await client.listWebhooks({
      select: 'id',
      limit: 1,
      filters: { id: `eq.${hookId}`, organization_id: `eq.${organizationId}` }
    })
  );
  if (!remaining.success || remaining.data.length !== 0)
    throw serviceError(
      'cleanup_unconfirmed',
      'Bookingmood did not confirm removal of the webhook.'
    );
};

export const bookingEvents = triggerGroup(spec, {
  key: 'booking_events',
  name: 'Booking Events',
  description: 'Watch bookings created or updated in the connected Bookingmood organization.',
  eventSchema: bookingEventSchema
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        if (ctx.input.pageToken !== null)
          throw serviceError(
            'invalid_page_token',
            'Bookingmood webhook target discovery does not paginate.'
          );
        const client = new BookingmoodClient(ctx.auth.token);
        try {
          const organization = await readOrganization(client);
          if (!organization) return { targets: [], nextPageToken: null };
          // Read access is not a write test; register checks actual write and event access.
          await client.listWebhooks({ select: 'id', limit: 1 });
          return {
            targets: [
              {
                webhookTargetIdentifier: targetIdentifier(organization.id),
                webhookTargetPayload: { organizationId: organization.id },
                name:
                  organization.company_name ||
                  organization.name?.default ||
                  'Bookingmood organization',
                metadata: { organizationId: organization.id },
                targetOwnership: 'multi_user'
              }
            ],
            nextPageToken: null
          };
        } catch (error) {
          if ([403, 404].includes(getUpstreamErrorStatus(error) ?? 0))
            return { targets: [], nextPageToken: null };
          throw error;
        }
      },
      webhookRegister: async ctx => {
        const { webhookTargetIdentifier, webhookTargetPayload, webhookUrl } = ctx.input;
        const target = targetSchema.safeParse(webhookTargetPayload);
        if (
          !target.success ||
          webhookTargetIdentifier !== targetIdentifier(target.data.organizationId)
        )
          throw serviceError('invalid_target', 'The Bookingmood webhook target is invalid.');
        const { organizationId } = target.data;
        const url = URL.canParse(webhookUrl) ? new URL(webhookUrl) : null;
        if (!url || url.protocol !== 'https:' || url.username || url.password || url.hash)
          throw serviceError(
            'invalid_endpoint',
            'Bookingmood requires a public HTTPS webhook URL.'
          );
        const client = new BookingmoodClient(ctx.auth.token);
        if ((await readOrganization(client))?.id !== organizationId)
          throw serviceError(
            'organization_mismatch',
            'The API key is not for the selected Bookingmood organization.'
          );
        const signingSecret = randomBytes(32).toString('hex');
        const result: unknown = await client.createWebhook({
          organization_id: organizationId,
          endpoint: webhookUrl,
          events: [...supportedEvents],
          description: 'Booking created and updated',
          signing_secret: signingSecret
        });
        const hook = hookSchema.safeParse(result);
        if (
          !hook.success ||
          hook.data.organization_id !== organizationId ||
          hook.data.endpoint !== webhookUrl ||
          hook.data.signing_secret !== signingSecret ||
          hook.data.events.length !== supportedEvents.length ||
          !supportedEvents.every(event => hook.data.events.includes(event))
        ) {
          const identity = hookIdentitySchema.safeParse(result);
          if (identity.success) {
            await removeHook(client, organizationId, identity.data.id);
          } else {
            // Look up the exact endpoint and only clean up a hook bearing this attempt's secret.
            const candidates = z
              .array(hookIdentitySchema.extend({ signing_secret: z.string() }))
              .safeParse(
                await client.listWebhooks({
                  select: 'id,signing_secret',
                  limit: 2,
                  filters: {
                    organization_id: `eq.${organizationId}`,
                    endpoint: `eq.${webhookUrl}`
                  }
                })
              );
            if (!candidates.success || candidates.data.length >= 2)
              throw serviceError(
                'cleanup_unconfirmed',
                'Bookingmood returned an unknown webhook configuration. Check the webhook settings before retrying.'
              );
            const created = candidates.data.find(
              candidate => candidate.signing_secret === signingSecret
            );
            if (created) await removeHook(client, organizationId, created.id);
          }
          throw serviceError(
            'configuration_mismatch',
            'Bookingmood did not confirm the requested webhook configuration.'
          );
        }
        return {
          webhookRegistrationIdentifier: hook.data.id,
          webhookRegistrationPayload: {
            organizationId,
            webhookId: hook.data.id,
            signingSecret
          }
        };
      },
      webhookUnregister: async ctx => {
        const registration = registrationSchema.safeParse(
          ctx.input.webhookRegistrationPayload
        );
        if (!registration.success)
          throw serviceError(
            'invalid_registration',
            'The saved Bookingmood webhook registration is invalid.'
          );
        const { organizationId, webhookId } = registration.data;
        const client = new BookingmoodClient(ctx.auth.token);
        if ((await readOrganization(client))?.id !== organizationId)
          throw serviceError(
            'organization_mismatch',
            'The API key is not for the registered Bookingmood organization.'
          );
        await removeHook(client, organizationId, webhookId);
      }
    },
    process: async ctx => {
      const { request, webhookRegistrationPayload } = ctx.input;
      const skip = (reason: string, status: number, headers?: Record<string, string>) => {
        const code = `bookingmood_webhook_${reason}`;
        if (status >= 400) ctx.warn(code);
        else ctx.info(code);
        return skipWebhook(code, { status, headers });
      };
      const registration = registrationSchema.safeParse(webhookRegistrationPayload);
      if (!registration.success) return skip('invalid_registration', 500);
      if (request.method !== 'POST') return skip('method_not_allowed', 405, { Allow: 'POST' });
      let rawBody: Buffer;
      try {
        rawBody = Buffer.from(await request.arrayBuffer());
      } catch {
        return skip('invalid_body', 400);
      }
      const id = request.headers.get('webhook-id');
      const timestamp = request.headers.get('webhook-timestamp');
      const signature = request.headers.get('webhook-signature');
      const candidates = signature
        ?.split(/\s+/)
        .filter(value => /^v1,[A-Za-z0-9+/]{43}=$/.test(value));
      if (
        !id ||
        !uuid.safeParse(id).success ||
        !timestamp ||
        !/^\d{1,12}$/.test(timestamp) ||
        !candidates?.length
      )
        return skip('signature_invalid', 401);
      if (Math.abs(Date.now() / 1000 - Number(timestamp)) > 300)
        return skip('timestamp_expired', 401);
      const signed = Buffer.concat([Buffer.from(`${id}.${timestamp}.`), rawBody]);
      if (
        !candidates.some(value =>
          verifyHmacSignature({
            secret: registration.data.signingSecret,
            payload: signed,
            digest: 'base64',
            prefix: 'v1,',
            signature: value
          })
        )
      )
        return skip('signature_invalid', 401);

      let body: unknown;
      try {
        body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(rawBody));
      } catch {
        return skip('invalid_json', 400);
      }
      const envelope = envelopeSchema.safeParse(body);
      if (!envelope.success) return skip('invalid_envelope', 400);
      if (envelope.data.id !== id) return skip('event_id_mismatch', 403);
      if (!supportedEvents.some(event => event === envelope.data.event_type))
        return skip('unsupported_event', 200);
      const event = bookingEventSchema.safeParse(envelope.data);
      if (!event.success) return skip('invalid_envelope', 400);
      const { new: booking, old: previous } = event.data.payload;
      if (
        booking.organization_id !== registration.data.organizationId ||
        (previous &&
          (previous.organization_id !== booking.organization_id || previous.id !== booking.id))
      )
        return skip('organization_mismatch', 403);

      // Automatic delivery is routed through subscriptions to the verified target.
      return {
        events: [{ payload: event.data, matchers: [], idempotencyKey: event.data.id }],
        response: { status: 200 }
      };
    }
  })
  .routingMatchers(async () => [])
  .build();

const bookingTrigger = (key: string, name: string, type: (typeof supportedEvents)[number]) => {
  const inputSchema = bookingEventSchema.extend({ event_type: z.literal(type) });
  return SlateTrigger.create(spec, { key, name })
    .triggerGroup(bookingEvents)
    .input(inputSchema)
    .output(outputSchema)
    .eventAttributes(['bookingId', 'organizationId'])
    .matches(payload => inputSchema.safeParse(payload).success)
    .map(async ({ input }) => ({
      type: input.event_type,
      id: input.id,
      output: {
        bookingId: input.payload.new.id,
        organizationId: input.payload.new.organization_id,
        occurredAt: input.date,
        booking: input.payload.new,
        previousBooking: input.payload.old ?? null
      }
    }))
    .build();
};

export const bookingCreated = bookingTrigger(
  'booking_created',
  'Booking Created',
  'bookings.created'
);
export const bookingUpdated = bookingTrigger(
  'booking_updated',
  'Booking Updated',
  'bookings.updated'
);
