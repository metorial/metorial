import { Buffer } from 'node:buffer';
import {
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { pdfmonkeyServiceError } from '../lib/errors';
import { spec } from '../spec';

const uuid = z.string().regex(/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i);
const workspaceMatcher = (workspaceId: string) => ({ workspaceId: workspaceId.toLowerCase() });
const signatureValue = /^[A-Za-z0-9+/]{43}=$/;
const registrationSchema = z.object({
  workspaceId: uuid.meta({ title: 'Workspace ID', description: 'PDFMonkey workspace ID.' }),
  signingSecret: z
    .string()
    .min(22)
    .max(256)
    .regex(/^whsec_[A-Za-z0-9+/]+={0,2}$/)
    .refine(value => {
      const encoded = value.slice(6);
      return (
        Buffer.from(encoded, 'base64').toString('base64').replace(/=+$/, '') ===
        encoded.replace(/=+$/, '')
      );
    })
    .meta({
      title: 'Signing secret',
      description: 'The signing secret for this endpoint shown in PDFMonkey Webhooks.'
    })
});
const statusSchema = z.enum(['success', 'failure']);
const cardSchema = z.object({
  id: uuid,
  app_id: uuid,
  document_template_id: uuid,
  status: z.string(),
  updated_at: z.iso.datetime({ offset: true }),
  filename: z.string().nullable().optional(),
  output_type: z.string().nullable().optional(),
  failure_cause: z.string().nullable().optional(),
  download_url: z
    .url({ protocol: /^https$/ })
    .nullable()
    .optional()
});
const envelopeSchema = z.object({ document: cardSchema });
const quotaWarningSchema = z.object({
  period_start: z.iso.datetime({ offset: true }),
  period_end: z.iso.datetime({ offset: true }),
  available_documents: z.number().int().nonnegative(),
  threshold: z.union([z.literal(80), z.literal(100)])
});
const outputSchema = z.object({
  documentId: uuid,
  workspaceId: uuid,
  templateId: uuid,
  status: statusSchema,
  updatedAt: z.iso.datetime({ offset: true }),
  filename: z.string().nullable(),
  outputType: z.string().nullable(),
  failureCause: z.string().nullable(),
  downloadUrl: z.url({ protocol: /^https$/ }).nullable()
});
const eventSchema = outputSchema.extend({ messageId: z.string().min(1) });
const workspacePageSchema = z.object({
  apps: z.array(z.object({ id: uuid })).max(100),
  meta: z.object({
    current_page: z.number().int().positive(),
    next_page: z.number().int().positive().nullable()
  })
});
const eventKey = (event: z.infer<typeof eventSchema>) =>
  `pdfmonkey:${event.workspaceId}:${event.messageId}`;

// https://pdfmonkey.io/docs/generating-documents/webhooks/
// https://docs.svix.com/receiving/verifying-payloads/how-manual
export const documentGeneration = triggerGroup(spec, {
  key: 'document_generation',
  name: 'Document Generation',
  description:
    'Receive notifications when document generation succeeds or fails in PDFMonkey.',
  eventSchema
})
  .routingMatchers(async ({ auth }) => {
    const client = new Client(auth);
    const workspaces = new Set<string>();
    for (let page = 1; page <= 10; page++) {
      const { apps, meta } = parseWithServiceError(
        workspacePageSchema,
        await client.listWebhookWorkspaces(page),
        'PDFMonkey returned an invalid workspace page.'
      );
      if (
        meta.current_page !== page ||
        (meta.next_page !== null && meta.next_page !== page + 1)
      )
        throw pdfmonkeyServiceError('PDFMonkey returned inconsistent workspace pagination.');
      for (const workspace of apps) workspaces.add(workspace.id.toLowerCase());
      if (meta.next_page === null) return [...workspaces].map(workspaceMatcher);
    }
    throw pdfmonkeyServiceError(
      'Too many PDFMonkey workspace pages to resolve delivery access.'
    );
  })
  .webhook({
    manualRegistration: {
      userConfigSchema: registrationSchema,
      fullConfigSchema: registrationSchema,
      setup: async ({ input }) => ({
        webhookSetupDocument: [
          'Open Webhooks in the target PDFMonkey workspace. Requests are rejected until setup is complete; do not test the endpoint or generate documents during setup.',
          `In PDFMonkey, add an endpoint with URL \`${input.webhookUrl}\`. Subscribe to \`documents.generation.success\`, \`documents.generation.failure\`, or both. Leave channels empty to watch the whole workspace.`,
          'Copy the workspace ID from Settings. Enter it and the endpoint’s Signing Secret in the setup fields. Finish setup, then generate a test document in that workspace.'
        ].join('\n\n'),
        partialWebhookRegistrationPayload: {}
      }),
      finish: async ({ input }) => ({
        webhookRegistrationPayload: parseWithServiceError(
          registrationSchema,
          input.userWebhookRegistrationPayload,
          'Enter a PDFMonkey workspace ID and the endpoint signing secret.'
        )
      })
    },
    process: async ctx => {
      const reject = (reason: string, status: number, headers?: Record<string, string>) => {
        const code = `pdfmonkey_webhook_${reason}`;
        ctx.warn(code);
        return skipWebhook(code, { status, headers, body: '' });
      };
      const registration = registrationSchema.safeParse(ctx.input.webhookRegistrationPayload);
      if (!registration.success) return reject('registration_invalid', 500);
      const { request } = ctx.input;
      if (request.method !== 'POST')
        return reject('method_not_allowed', 405, { Allow: 'POST' });
      const messageId = request.headers.get('svix-id');
      const timestamp = request.headers.get('svix-timestamp');
      const signature = request.headers.get('svix-signature');
      if (!messageId || !timestamp || !signature) return reject('signature_missing', 401);
      const candidates = signature.split(' ').flatMap(entry => {
        const [version, value, ...extra] = entry.split(',');
        return version === 'v1' && value && !extra.length && signatureValue.test(value)
          ? [value]
          : [];
      });
      if (
        !/^[\w-]{1,128}$/.test(messageId) ||
        !/^\d{1,12}$/.test(timestamp) ||
        !candidates.length
      )
        return reject('signature_malformed', 401);
      if (Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) > 300)
        return reject('signature_stale', 401);

      const bytes = Buffer.from(await request.arrayBuffer());
      const payload = Buffer.concat([Buffer.from(`${messageId}.${timestamp}.`), bytes]);
      const secret = Buffer.from(registration.data.signingSecret.slice(6), 'base64');
      if (
        !candidates.some(value =>
          verifyHmacSignature({ secret, signature: value, digest: 'base64', payload })
        )
      )
        return reject('signature_invalid', 401);

      let raw: unknown;
      try {
        raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
      } catch {
        return reject('body_invalid', 400);
      }
      const envelope = envelopeSchema.safeParse(raw);
      if (!envelope.success && quotaWarningSchema.safeParse(raw).success)
        return reject('event_unsupported', 200);
      if (!envelope.success) return reject('payload_invalid', 400);
      const card = envelope.data.document;
      const matcher = workspaceMatcher(registration.data.workspaceId);
      if (workspaceMatcher(card.app_id).workspaceId !== matcher.workspaceId)
        return reject('workspace_mismatch', 403);
      const status = statusSchema.safeParse(card.status);
      if (!status.success) return reject('event_unsupported', 200);

      const event = {
        messageId,
        workspaceId: matcher.workspaceId,
        documentId: card.id,
        templateId: card.document_template_id,
        status: status.data,
        updatedAt: card.updated_at,
        filename: card.filename ?? null,
        outputType: card.output_type ?? null,
        failureCause: card.failure_cause ?? null,
        downloadUrl: card.download_url ?? null
      };
      return {
        events: [{ payload: event, matchers: [matcher], idempotencyKey: eventKey(event) }],
        response: { status: 200, body: '' }
      };
    }
  })
  .build();

const documentTrigger = (status: z.infer<typeof statusSchema>, key: string, name: string) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(documentGeneration)
    .input(eventSchema)
    .output(outputSchema)
    .eventAttributes(['workspaceId', 'templateId', 'documentId', 'status'])
    .matches(payload => {
      const event = eventSchema.safeParse(payload);
      return event.success && event.data.status === status;
    })
    .map(async ({ auth, input }) => {
      const { messageId: _, ...output } = input;
      const workspace = parseWithServiceError(
        z.object({ app: z.object({ id: uuid }) }),
        await new Client(auth).getWebhookWorkspace(input.workspaceId),
        'PDFMonkey returned an invalid workspace.'
      );
      if (workspaceMatcher(workspace.app.id).workspaceId !== input.workspaceId)
        throw pdfmonkeyServiceError('The PDFMonkey workspace does not match the delivery.');
      return { id: eventKey(input), type: `documents.generation.${status}`, output };
    })
    .build();

export const documentGenerated = documentTrigger(
  'success',
  'document_generated',
  'Document Generated'
);
export const documentGenerationFailed = documentTrigger(
  'failure',
  'document_generation_failed',
  'Document Generation Failed'
);
