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

const vendorType = 'TRIGGER_EVENT_INSPECTION_HAS_STARTED';
const id = z.string().min(1).max(256);
const uuid = z.uuid();
const url = z
  .string()
  .url()
  .refine(value => value.startsWith('https://'));
const org = z.object({ orgId: uuid });
// Organization IDs also appear as `role_` followed by the UUID without dashes.
const organizationId = z
  .string()
  .transform(value =>
    value.replace(
      /^role_([0-9a-f]{8})([0-9a-f]{4})([0-9a-f]{4})([0-9a-f]{4})([0-9a-f]{12})$/i,
      '$1-$2-$3-$4-$5'
    )
  )
  .pipe(uuid);
const registration = org.extend({ hookId: uuid, secret: z.string().min(1).max(4096), url });
const hookIdentity = z.object({
  webhook_id: uuid,
  url,
  organisation_id: organizationId
});
const hook = hookIdentity.extend({
  trigger_events: z.array(z.string()),
  enabled: z.literal(true)
});
const envelope = z.object({
  webhook_id: uuid,
  event: z.object({
    date_triggered: z.string().datetime({ offset: true }),
    event_types: z.array(z.string()),
    triggered_by: z.object({ organization: organizationId, user: id.optional() })
  }),
  resource: z.object({ id, type: z.string() })
});
const details = z.object({
  data: z.object({
    details: z.object({
      inspection_id: id,
      template_id: id.optional(),
      org_id: organizationId
    })
  })
});
const output = org.extend({
  inspectionId: id,
  templateId: id.optional(),
  triggeredByUserId: id.optional(),
  occurredAt: z.string().datetime({ offset: true })
});
const event = output.extend({ kind: z.literal('inspection.started'), deliveryId: id });
const key = (orgId: string) => `safetyculture:inspections:${orgId}`;
const skip = (reason: string, status: number, headers?: Record<string, string>) =>
  skipWebhook(`safetyculture_webhook_${reason}`, { status, headers });

async function organization(client: Client) {
  const { groups } = parseWithServiceError(
    z.object({
      groups: z.array(z.object({ id, name: z.string(), type: z.string().optional() }))
    }),
    await client.getWebhookOrganization(),
    'SafetyCulture returned invalid organization information.'
  );
  const organizations = groups.filter(group => group.type === 'organisation');
  if (organizations.length !== 1)
    throw createApiServiceError('SafetyCulture did not identify one webhook organization.');
  return parseWithServiceError(
    z.object({ id: organizationId, name: z.string() }),
    organizations[0],
    'SafetyCulture returned an invalid organization ID.'
  );
}

export let inspectionEvents = triggerGroup(spec, {
  key: 'inspections',
  name: 'Inspection Events',
  eventSchema: event
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        if (ctx.input.pageToken != null)
          throw createApiServiceError('Invalid SafetyCulture discovery token.');
        const client = new Client(ctx.auth);
        let account: Awaited<ReturnType<typeof organization>>;
        try {
          account = await organization(client);
        } catch (error) {
          const status = getUpstreamErrorStatus(error);
          if (status === 403 || status === 404) return { targets: [], nextPageToken: null };
          throw error;
        }
        return {
          targets: [
            {
              webhookTargetIdentifier: key(account.id),
              webhookTargetPayload: { orgId: account.id },
              metadata: { organizationId: account.id },
              name: account.name,
              targetOwnership: 'multi_user'
            }
          ],
          nextPageToken: null
        };
      },
      webhookRegister: async ctx => {
        const selected = parseWithServiceError(
          org,
          ctx.input.webhookTargetPayload,
          'Invalid SafetyCulture webhook target.'
        );
        const client = new Client(ctx.auth);
        if (
          key(selected.orgId) !== ctx.input.webhookTargetIdentifier ||
          (await organization(client)).id !== selected.orgId
        ) {
          throw createApiServiceError('The SafetyCulture organization has changed.');
        }
        const webhookUrl = parseWithServiceError(
          url,
          ctx.input.webhookUrl,
          'SafetyCulture requires an HTTPS callback URL.'
        );
        const { token: secret } = parseWithServiceError(
          z.object({ token: registration.shape.secret }),
          await client.getWebhookSigningSecret(),
          'SafetyCulture did not return an organization signing secret.'
        );
        const result = await client.createWebhook({
          url: webhookUrl,
          triggerEvents: [vendorType]
        });
        const hookId = parseWithServiceError(
          uuid,
          result?.webhook?.webhook_id,
          'SafetyCulture did not return a webhook ID.'
        );
        const actual = hook.safeParse(result.webhook);
        if (
          !actual.success ||
          actual.data.organisation_id !== selected.orgId ||
          actual.data.url !== webhookUrl ||
          actual.data.trigger_events.length !== 1 ||
          actual.data.trigger_events[0] !== vendorType
        ) {
          await client.deleteWebhook(hookId);
          throw createApiServiceError(
            'The SafetyCulture webhook did not match the requested configuration.'
          );
        }
        return {
          webhookRegistrationIdentifier: hookId,
          webhookRegistrationPayload: {
            orgId: selected.orgId,
            hookId,
            secret,
            url: webhookUrl
          }
        };
      },
      webhookUnregister: async ctx => {
        const saved = parseWithServiceError(
          registration,
          ctx.input.webhookRegistrationPayload,
          'Invalid SafetyCulture registration.'
        );
        const client = new Client(ctx.auth);
        if ((await organization(client)).id !== saved.orgId)
          throw createApiServiceError('The SafetyCulture organization has changed.');
        try {
          const current = parseWithServiceError(
            z.object({ webhook: hookIdentity }),
            await client.getWebhook(saved.hookId),
            'SafetyCulture returned an invalid webhook.'
          );
          if (
            current.webhook.organisation_id !== saved.orgId ||
            current.webhook.webhook_id !== saved.hookId ||
            current.webhook.url !== saved.url
          )
            throw createApiServiceError('The SafetyCulture webhook identity has changed.');
          await client.deleteWebhook(saved.hookId);
        } catch (error) {
          if (getUpstreamErrorStatus(error) !== 404) throw error;
          // The official protobuf list field is singular and omitted for an empty list.
          const result = parseWithServiceError(
            z.object({ webhook: z.array(hookIdentity).optional() }).strict(),
            await client.listWebhookConfigurations(),
            'SafetyCulture returned an invalid webhook list.'
          );
          if (
            result.webhook?.some(
              row => row.organisation_id !== saved.orgId || row.webhook_id === saved.hookId
            )
          )
            throw error;
        }
      }
    },
    process: async ctx => {
      const saved = registration.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success) return skip('registration_invalid', 500);
      const request = ctx.input.request;
      if (request.method !== 'POST') return skip('method_invalid', 405, { Allow: 'POST' });
      const signature = request.headers.get('x-safetyculture-signature');
      if (!signature || !/^[0-9a-f]{64}$/.test(signature))
        return skip('signature_header_invalid', 401);
      const bytes = new Uint8Array(await request.arrayBuffer());
      if (
        !verifyHmacSignature({
          secret: saved.data.secret,
          signature,
          digest: 'hex',
          payload: bytes
        })
      )
        return skip('signature_invalid', 401);
      const deliveryId = id.safeParse(request.headers.get('webhook-id'));
      if (!deliveryId.success) return skip('delivery_id_invalid', 400);
      let raw: unknown;
      try {
        raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
      } catch {
        return skip('json_invalid', 400);
      }
      const payload = envelope.safeParse(raw);
      if (!payload.success) return skip('envelope_invalid', 400);
      if (payload.data.webhook_id !== saved.data.hookId) {
        return skip('registration_mismatch', 403);
      }
      if (!payload.data.event.event_types.includes(vendorType))
        return skip('unsupported_event', 200);
      const inspection = details.safeParse(raw);
      if (
        !inspection.success ||
        payload.data.resource.type !== 'INSPECTION' ||
        inspection.data.data.details.inspection_id !== payload.data.resource.id
      )
        return skip('payload_invalid', 400);
      if (inspection.data.data.details.org_id !== saved.data.orgId)
        return skip('organization_mismatch', 403);
      return {
        events: [
          {
            idempotencyKey: deliveryId.data,
            matchers: [],
            payload: {
              kind: 'inspection.started',
              orgId: saved.data.orgId,
              deliveryId: deliveryId.data,
              inspectionId: payload.data.resource.id,
              templateId: inspection.data.data.details.template_id,
              triggeredByUserId: payload.data.event.triggered_by.user,
              occurredAt: payload.data.event.date_triggered
            }
          }
        ],
        response: { status: 200 }
      };
    }
  })
  // Automatic registration routes through the saved organization subscription.
  .routingMatchers(async () => [])
  .build();

export let inspectionStarted = SlateTrigger.create(spec, {
  key: 'inspection_started',
  name: 'Inspection Started'
})
  .triggerGroup(inspectionEvents)
  .input(event)
  .output(output)
  .eventAttributes(['orgId', 'inspectionId', 'templateId'])
  .matches(payload => event.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: input.kind,
    id: input.deliveryId,
    output: output.parse(input)
  }))
  .build();
