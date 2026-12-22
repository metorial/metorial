import {
  assertNewPageToken,
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const names = [
  'created',
  'updated',
  'deleted',
  'issued',
  'viewed',
  'downloaded',
  'shared',
  'expired'
] as const;
const types = names.map(name => `credential.${name}` as const);
const engagement = new Set([
  'credential.viewed',
  'credential.downloaded',
  'credential.shared'
]);
const signatureHeader = 'x-webhook-signature';
const registrationSchema = z.object({
  secret: z.string().trim().min(1).max(1024).meta({
    title: 'Webhook secret',
    description:
      'Signing secret for this Certifier webhook, from Settings → Developers → Webhooks.'
  })
});
const id = z.string().min(1).max(256);
const dateTime = z.string().datetime({ offset: true });
const envelope = z.object({ id, type: z.string().min(1), createdAt: dateTime });
const credential = z
  .object({
    id,
    publicId: id,
    groupId: id,
    status: z.string().min(1),
    recipient: z
      .object({ id, name: z.string(), email: z.string().nullish() })
      .passthrough()
      .nullable(),
    issueDate: z.string().nullable(),
    expiryDate: z.string().nullable(),
    attributes: z.record(z.string(), z.unknown()).optional(),
    customAttributes: z.record(z.string(), z.unknown()).optional(),
    createdAt: dateTime,
    updatedAt: dateTime
  })
  .passthrough();
const interaction = z
  .object({
    id,
    credentialId: id,
    eventType: z.string().min(1),
    triggeredBy: z.enum(['recipient', 'guest']),
    triggeredAt: dateTime
  })
  .passthrough();
const eventSchema = envelope.extend({
  type: z.enum(
    types as [
      `credential.${(typeof names)[number]}`,
      ...`credential.${(typeof names)[number]}`[]
    ]
  ),
  data: z.object({
    resource: z.object({ id, type: z.literal('credential') }),
    credential,
    credentialInteraction: interaction.optional()
  })
});
const outputSchema = z.object({
  eventId: id,
  occurredAt: dateTime,
  credentialId: id,
  groupId: id,
  status: z.string(),
  credential,
  interaction: interaction.optional()
});
const templatesPage = z.object({
  data: z.array(z.object({ id })).max(100),
  pagination: z.object({ next: z.string().min(1).max(4096).nullable() }).optional()
});
const matcher = (groupId: string) => ({ groupId });

export const credentialEvents = triggerGroup(spec, {
  key: 'credential_events',
  name: 'Credential Events',
  eventSchema
})
  .webhook({
    manualRegistration: {
      userConfigSchema: registrationSchema,
      fullConfigSchema: registrationSchema,
      setup: async ctx => ({
        webhookSetupDocument: [
          'Use a workspace access token that can list credential templates.',
          'In Certifier, open **Settings → Developers → Webhooks** and create a dedicated webhook with a temporary HTTPS URL you control. Do not select any production traffic for that URL.',
          'Copy its signing secret here and finish setup **before saving or testing** the final callback URL.',
          `Edit the Certifier webhook to use \`${ctx.input.webhookUrl}\` and select the credential events you want to receive.`
        ].join('\n\n'),
        partialWebhookRegistrationPayload: {}
      }),
      finish: async ctx => ({
        webhookRegistrationPayload: parseWithServiceError(
          registrationSchema,
          ctx.input.userWebhookRegistrationPayload,
          'Enter the signing secret for the Certifier webhook.'
        )
      })
    },
    process: async ctx => {
      const { request } = ctx.input;
      const skip = (
        reason: string,
        status: number,
        body: string,
        headers?: Record<string, string>
      ) => {
        const code = `certifier_webhook_${reason}`;
        ctx.warn({ message: body, data: { reason: code } });
        return skipWebhook(code, { status, body, headers });
      };
      const saved = registrationSchema.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success)
        return skip('registration_invalid', 500, 'Invalid Certifier webhook registration.');
      if (request.method !== 'POST')
        return skip('method_invalid', 405, 'Use POST.', { Allow: 'POST' });
      const signature = request.headers.get(signatureHeader);
      if (!signature)
        return skip('signature_missing', 401, 'Missing Certifier webhook signature.');
      if (!/^[\da-f]{64}$/i.test(signature))
        return skip('signature_malformed', 401, 'Malformed Certifier webhook signature.');
      const raw = new Uint8Array(await request.arrayBuffer());
      // The per-webhook signing secret is the registration identity: Certifier
      // does not supply a workspace or hook ID in the signed envelope.
      if (
        !verifyHmacSignature({
          secret: saved.data.secret,
          payload: raw,
          signature: signature.toLowerCase(),
          digest: 'hex'
        })
      ) {
        return skip('signature_invalid', 401, 'Invalid Certifier webhook signature.');
      }
      let payload: unknown;
      try {
        payload = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        return skip('body_invalid', 400, 'Invalid Certifier webhook JSON.');
      }
      const summary = envelope.safeParse(payload);
      if (!summary.success)
        return skip('payload_invalid', 400, 'Invalid Certifier event envelope.');
      // The signed creation timestamp is stable across retries. Four days
      // cover the provider's published retry windows, including 3.5 days.
      const age = Date.now() - Date.parse(summary.data.createdAt);
      if (age > 4 * 86_400_000 || age < -5 * 60_000) {
        return skip(
          'timestamp_invalid',
          401,
          'Certifier event is outside the delivery window.'
        );
      }
      if (!types.some(type => type === summary.data.type))
        return skip('type_unsupported', 200, 'Unsupported Certifier event.');
      const event = eventSchema.safeParse(payload);
      if (!event.success)
        return skip('payload_invalid', 400, 'Invalid Certifier credential event.');
      const { data, type } = event.data;
      if (
        data.resource.id !== data.credential.id ||
        (data.credentialInteraction &&
          data.credentialInteraction.credentialId !== data.credential.id)
      ) {
        return skip('identity_mismatch', 403, 'Certifier resource IDs do not agree.');
      }
      const activity = data.credentialInteraction?.eventType;
      if (
        engagement.has(type) !== Boolean(activity) ||
        (type === 'credential.viewed' && activity !== 'credential_viewed') ||
        (type === 'credential.downloaded' && activity !== 'credential_downloaded') ||
        (type === 'credential.shared' &&
          !activity?.startsWith('credential_shared_to_') &&
          activity !== 'credential_added_to_linkedin_profile')
      ) {
        return skip(
          'interaction_invalid',
          400,
          'Certifier interaction does not match the event type.'
        );
      }
      return {
        events: [
          {
            payload: event.data,
            matchers: [matcher(data.credential.groupId)],
            idempotencyKey: event.data.id
          }
        ],
        response: { status: 200, body: '' }
      };
    }
  })
  .routingMatchers(async ctx => {
    const client = new Client(ctx.auth);
    const groups = new Set<string>();
    const cursors = new Set<string>();
    let cursor: string | undefined;
    for (let pageIndex = 0; pageIndex < 10; pageIndex++) {
      const page = parseWithServiceError(
        templatesPage,
        await client.listGroups(100, cursor),
        'Certifier returned an invalid credential template page.'
      );
      for (const group of page.data) groups.add(group.id);
      cursor = page.pagination?.next ?? undefined;
      if (!cursor) return [...groups].map(matcher);
      assertNewPageToken(cursors, cursor, () =>
        createApiServiceError('Certifier repeated a credential template cursor.')
      );
    }
    throw createApiServiceError(
      'Certifier template discovery exceeded ten pages; callback routing could not be completed.'
    );
  })
  .build();

export const credentialTriggers = names.map(name =>
  SlateTrigger.create(spec, {
    key: `credential_${name}`,
    name: `Credential ${name[0]!.toUpperCase()}${name.slice(1)}`,
    description: `Receive a notification when a Certifier credential is ${name}.`
  })
    .triggerGroup(credentialEvents)
    .input(eventSchema)
    .output(outputSchema)
    .eventAttributes(['credentialId', 'groupId', 'status'])
    .matches(payload => {
      const event = eventSchema.safeParse(payload);
      return event.success && event.data.type === `credential.${name}`;
    })
    .map(async ctx => ({
      id: ctx.input.id,
      type: ctx.input.type,
      output: {
        eventId: ctx.input.id,
        occurredAt: ctx.input.createdAt,
        credentialId: ctx.input.data.credential.id,
        groupId: ctx.input.data.credential.groupId,
        status: ctx.input.data.credential.status,
        credential: ctx.input.data.credential,
        interaction: ctx.input.data.credentialInteraction
      }
    }))
    .build()
);
