import { createHash, randomBytes } from 'node:crypto';
import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  timingSafeStringEqual,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const automationId = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const secret = z.string().regex(/^[a-f0-9]{64}$/);
const ownerHeader = 'x-docsautomator-automation-id';
const secretHeader = 'x-docsautomator-webhook-secret';
const setupInput = z.object({
  automationId: automationId.describe(
    'Automation ID from the automation settings or List Automations.'
  )
});
const registration = setupInput.extend({ secret });
const matcher = (id: string) => ({ automationId: id });
const text = z.string().min(1);
const record = z.record(z.string(), z.unknown());
const optionalText = text.nullish();
const person = z.object({
  email: z.string().nullish(),
  name: z.string().nullish(),
  signerIndex: z.number().int().positive().optional(),
  role: z.string().nullish(),
  status: optionalText,
  typedName: z.string().nullish(),
  signedAt: optionalText,
  acceptedAt: optionalText
});
const mail = z.object({
  kind: text,
  to: text,
  signerIndex: z.number().int().positive().nullish(),
  outcome: z.enum(['accepted', 'failed', 'unknown']),
  provider: optionalText,
  providerMessageId: optionalText,
  sentAt: optionalText,
  error: record.nullish()
});

const approvalTypes = [
  'document.approval_rejected',
  'esign.approval_requested',
  'esign.approval_approved',
  'esign.approval_rejected'
] as const;
const types = z.enum([
  'document.created',
  'esign.session_created',
  'esign.signer_signed',
  'esign.session_completed',
  'esign.session_declined',
  'esign.session_expired',
  'esign.email_sent',
  'esign.email_failed',
  ...approvalTypes
]);
const delivery = z.object({
  event: types,
  status: text,
  documentName: z.string().nullish(),
  sessionId: optionalText,
  logId: optionalText,
  pdfUrl: optionalText,
  googleDocUrl: optionalText,
  signedPdfUrl: optionalText,
  completedAt: optionalText,
  expiredAt: optionalText,
  expiresAt: optionalText,
  declinedAt: optionalText,
  reason: z.string().nullish(),
  closeType: z.enum(['signature', 'acceptance']).nullish(),
  deliveryMethod: optionalText,
  signer: person.optional(),
  signers: z.array(person).optional(),
  pendingSigners: z.array(person).optional(),
  declinedBy: person.optional(),
  progress: z
    .object({ completed: z.number(), total: z.number(), allSigned: z.boolean() })
    .optional(),
  email: mail.optional(),
  approval: record.optional(),
  webhookParams: record.nullish(),
  additionalParams: record.nullish()
});
const output = delivery
  .omit({ additionalParams: true, pdfUrl: true, signedPdfUrl: true, googleDocUrl: true })
  .extend({ automationId });
const eventSchema = output.extend({
  deliveryId: z.string().regex(/^[a-z_.]+:[a-f0-9]{64}$/)
});
type ProviderEvent = z.infer<typeof delivery>;
type TriggerEvent = z.infer<typeof eventSchema>;
type EventType = z.infer<typeof types>;

const hasEventIdentity = (data: ProviderEvent | TriggerEvent) => {
  const emitted = 'deliveryId' in data;
  if (emitted && !data.deliveryId.startsWith(`${data.event}:`)) return false;
  // For an emitted document event, the hashed ID stands in for the original link or run ID.
  if (data.event === 'document.created') {
    return emitted || Boolean(data.logId || data.pdfUrl || data.googleDocUrl);
  }
  if (data.event === 'document.approval_rejected') return Boolean(data.logId && data.approval);
  if (!data.sessionId) return false;
  switch (data.event) {
    case 'esign.signer_signed':
      return data.signer?.signerIndex !== undefined;
    case 'esign.email_sent':
      return data.email?.outcome === 'accepted';
    case 'esign.email_failed':
      return data.email?.outcome === 'failed' || data.email?.outcome === 'unknown';
    case 'esign.approval_requested':
    case 'esign.approval_approved':
    case 'esign.approval_rejected':
      return Boolean(data.approval);
    default:
      return true;
  }
};

const makeDeliveryId = (id: string, data: ProviderEvent, raw: string) => {
  const identity = [
    id,
    data.event,
    data.sessionId ?? data.logId ?? data.pdfUrl ?? data.googleDocUrl
  ];
  if (data.event === 'esign.signer_signed') identity.push(String(data.signer?.signerIndex));
  if (data.email) {
    // Not all failed sends have a provider message ID or timestamp.
    identity.push(
      data.email.providerMessageId ??
        (data.email.sentAt
          ? JSON.stringify([data.email.kind, data.email.to, data.email.sentAt])
          : raw)
    );
  }
  return `${data.event}:${createHash('sha256').update(JSON.stringify(identity)).digest('hex')}`;
};

const apiAutomations = z.array(
  z.union([
    z.object({ _id: automationId }),
    z.object({ id: automationId }),
    z.object({ docId: automationId })
  ])
);
const apiList = z.union([z.object({ automations: apiAutomations }), apiAutomations]);

export const automationEvents = triggerGroup(spec, {
  key: 'automation_events',
  name: 'Automation Events',
  description: 'Receive document, approval, signing, acceptance, and signing email updates.',
  eventSchema
})
  .webhook({
    manualRegistration: {
      userConfigSchema: setupInput,
      fullConfigSchema: registration,
      setup: async ({ input }) => {
        if (
          !URL.canParse(input.webhookUrl) ||
          new URL(input.webhookUrl).protocol !== 'https:'
        ) {
          throw createApiServiceError(
            'DocsAutomator webhook setup requires an HTTPS receiver URL.'
          );
        }
        const value = randomBytes(32).toString('hex');
        return {
          webhookSetupDocument: [
            '1. Enter the ID of the DocsAutomator automation and finish this setup before saving or testing the webhook in DocsAutomator.',
            '2. In that automation, open **Actions → Add action → Webhook or AI agent** and choose **Webhook** under **Send to**.',
            `3. Set the webhook URL to \`${input.webhookUrl}\`.`,
            `4. Under **Headers**, set \`${ownerHeader}\` to the same automation ID and \`${secretHeader}\` to the following secret: \`${value}\`. Do not use your workspace API key as the secret.`,
            '5. To stop delivery, remove the webhook action in DocsAutomator.'
          ].join('\n'),
          partialWebhookRegistrationPayload: { secret: value }
        };
      },
      finish: async ({ input }) => ({
        webhookRegistrationPayload: parseWithServiceError(
          registration,
          {
            automationId: input.userWebhookRegistrationPayload.automationId,
            secret: input.partialWebhookRegistrationPayload.secret
          },
          'Provide the DocsAutomator automation ID and complete webhook setup.'
        )
      })
    },
    process: async ctx => {
      const { request, webhookRegistrationPayload } = ctx.input;
      const reject = (reason: string, status: number, headers?: Record<string, string>) => {
        const code = `docsautomator_webhook_${reason}`;
        if (status !== 200) ctx.warn(code);
        return skipWebhook(code, { status, headers, body: '' });
      };
      const saved = registration.safeParse(webhookRegistrationPayload);
      if (!saved.success) return reject('registration_invalid', 500);
      if (request.method !== 'POST')
        return reject('method_not_allowed', 405, { Allow: 'POST' });
      const supplied = secret.safeParse(request.headers.get(secretHeader));
      // DocsAutomator provides custom headers, but does not document request signing or a timestamp.
      if (!supplied.success || !timingSafeStringEqual(saved.data.secret, supplied.data)) {
        return reject('secret_invalid', 401);
      }
      if (request.headers.get(ownerHeader) !== saved.data.automationId) {
        return reject('automation_mismatch', 403);
      }
      let raw: string;
      let json: unknown;
      try {
        raw = new TextDecoder('utf-8', { fatal: true }).decode(await request.arrayBuffer());
        json = JSON.parse(raw);
      } catch {
        return reject('body_invalid', 400);
      }
      const envelope = z
        .object({ event: text.optional(), message: text.optional() })
        .loose()
        .safeParse(json);
      if (!envelope.success) return reject('payload_invalid', 400);
      let candidate = envelope.data;
      // The API introduction also documents a legacy success envelope without an event field.
      if (candidate.event === undefined && candidate.message === 'success') {
        candidate = { ...candidate, event: 'document.created', status: 'completed' };
      }
      if (candidate.event === undefined) return reject('payload_invalid', 400);
      if (!types.safeParse(candidate.event).success) return reject('unsupported_event', 200);
      const parsed = delivery.safeParse(candidate);
      if (!parsed.success || !hasEventIdentity(parsed.data))
        return reject('payload_invalid', 400);
      const deliveryId = makeDeliveryId(saved.data.automationId, parsed.data, raw);
      // Project onto the event schema before returning it; provider download links are private.
      const payload = eventSchema.safeParse({
        ...parsed.data,
        webhookParams: parsed.data.webhookParams ?? parsed.data.additionalParams,
        automationId: saved.data.automationId,
        deliveryId
      });
      if (!payload.success) return reject('payload_invalid', 400);
      return {
        response: { status: 200, body: '' },
        events: [
          {
            matchers: [matcher(saved.data.automationId)],
            payload: payload.data,
            idempotencyKey: deliveryId
          }
        ]
      };
    }
  })
  .routingMatchers(async ctx => {
    const data = parseWithServiceError(
      apiList,
      await new Client(ctx.auth).listAutomations(),
      'DocsAutomator returned an invalid automation list.'
    );
    const rows = Array.isArray(data) ? data : data.automations;
    return [
      ...new Set(rows.map(row => ('_id' in row ? row._id : 'id' in row ? row.id : row.docId)))
    ].map(matcher);
  })
  .build();

const makeTrigger = (
  key: string,
  name: string,
  description: string,
  selected: readonly EventType[]
) =>
  SlateTrigger.create(spec, { key, name, description })
    .triggerGroup(automationEvents)
    .input(eventSchema)
    .output(output)
    .eventAttributes(['automationId', 'event', 'status', 'sessionId', 'closeType'])
    .matches(value => {
      const parsed = eventSchema.safeParse(value);
      return (
        parsed.success && selected.includes(parsed.data.event) && hasEventIdentity(parsed.data)
      );
    })
    .map(async ({ input: { deliveryId, ...data } }) => ({
      type: data.event,
      id: deliveryId,
      output: data
    }))
    .build();

export const automationTriggers = [
  makeTrigger(
    'document_created',
    'Document Created',
    'An automation generated or released a document.',
    ['document.created']
  ),
  makeTrigger(
    'approval_changed',
    'Approval Changed',
    'An approval was requested, granted, or rejected.',
    approvalTypes
  ),
  makeTrigger(
    'signing_session_created',
    'Signing Session Created',
    'A signing or acceptance session has links ready for manual delivery.',
    ['esign.session_created']
  ),
  makeTrigger(
    'signer_signed',
    'Signer Signed or Accepted',
    'A recipient signed or accepted the document.',
    ['esign.signer_signed']
  ),
  makeTrigger(
    'signing_session_completed',
    'Signing Session Completed',
    'All recipients signed or accepted the document.',
    ['esign.session_completed']
  ),
  makeTrigger(
    'signing_session_declined',
    'Signing Session Declined',
    'A recipient declined the document.',
    ['esign.session_declined']
  ),
  makeTrigger(
    'signing_session_expired',
    'Signing Session Expired',
    'The session expired before all recipients finished.',
    ['esign.session_expired']
  ),
  makeTrigger(
    'signing_email_outcome',
    'Signing Email Outcome',
    'A signing email was accepted by the mail provider, failed, or has an unknown outcome.',
    ['esign.email_sent', 'esign.email_failed']
  )
];
