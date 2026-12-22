import { randomBytes } from 'node:crypto';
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

const resourceId = z.string().regex(/^[A-Za-z0-9_-]+$/);
const target = z.object({ formId: resourceId });
const receipt = z.object({ id: resourceId });
const registration = target.extend({
  webhookId: resourceId,
  signingSecret: z.string().regex(/^[a-f0-9]{64}$/)
});
const eventType = 'FORM_RESPONSE';
const envelope = z.object({ eventId: z.string().min(1), eventType: z.string() });
const submission = z.object({
  submissionId: resourceId,
  responseId: resourceId.optional(),
  respondentId: resourceId,
  formId: resourceId,
  formName: z.string(),
  createdAt: z.iso.datetime({ offset: true }),
  fields: z.array(
    z.looseObject({
      key: z.string(),
      label: z.string().nullable(),
      type: z.string(),
      value: z.unknown()
    })
  )
});
const eventSchema = envelope.extend({
  eventType: z.literal(eventType),
  createdAt: z.iso.datetime({ offset: true }),
  data: submission
});
const outputSchema = submission.extend({ eventId: z.string().min(1) });
const identifier = (formId: string) => `form:${formId}`;
const hasApiKey = (auth: { token: string; credentialKind?: 'api_key' | 'oauth' }) =>
  // Old connection outputs may not identify their auth method. Do not infer
  // webhook eligibility from the token text alone.
  auth.credentialKind === 'api_key' && /^tly-\S+$/.test(auth.token);

const requireApiKey = (auth: Parameters<typeof hasApiKey>[0]) => {
  if (!hasApiKey(auth))
    throw createApiServiceError(
      'Connect or reconnect with a Tally API key to manage form submission webhooks.'
    );
};

async function findFormWebhook(client: Client, formId: string, webhookId: string) {
  const listing = z.object({
    page: z.number().int(),
    hasMore: z.boolean(),
    webhooks: z.array(z.looseObject({ id: resourceId, formId: z.literal(formId) })).max(100)
  });
  for (let page = 1; page <= 10; page++) {
    const result = parseWithServiceError(
      listing,
      await client.listFormWebhooks(formId, page),
      'Invalid Tally webhook list.'
    );
    if (
      result.page !== page ||
      new Set(result.webhooks.map(hook => hook.id)).size !== result.webhooks.length
    )
      throw createApiServiceError('Tally returned an inconsistent webhook page.');
    const hook = result.webhooks.find(hook => hook.id === webhookId);
    if (hook) return hook;
    if (!result.hasMore) return undefined;
  }
  throw createApiServiceError('Could not confirm the Tally webhook after ten pages.');
}

export const formSubmissions = triggerGroup(spec, {
  key: 'form_submissions',
  name: 'Form Submissions',
  eventSchema
})
  .webhook({
    autoRegistration: {
      async webhookTargetList(ctx) {
        const page =
          ctx.input.pageToken === null
            ? 1
            : parseWithServiceError(
                z.number().int().min(2).max(10),
                ctx.input.pageToken,
                'Invalid Tally discovery page.'
              );
        if (!hasApiKey(ctx.auth)) return { targets: [], nextPageToken: null };
        const result = await new Client(ctx.auth).listForms({ page, limit: 500 });
        const partial = page === 10 && result.hasMore;
        if (partial) ctx.warn('tally_webhook_discovery_limit');
        return {
          targets: result.items
            .filter(form => form.status === 'PUBLISHED')
            .map(form => {
              const payload = parseWithServiceError(
                target,
                { formId: form.id },
                'Invalid Tally form ID.'
              );
              return {
                webhookTargetIdentifier: identifier(payload.formId),
                webhookTargetPayload: payload,
                targetOwnership: 'multi_user' as const,
                name: form.name || form.id,
                metadata: payload
              };
            }),
          nextPageToken: result.hasMore && !partial ? page + 1 : null,
          ...(partial ? { isPartial: true } : {})
        };
      },
      async webhookRegister(ctx) {
        requireApiKey(ctx.auth);
        const payload = parseWithServiceError(
          target,
          ctx.input.webhookTargetPayload,
          'Invalid Tally webhook target.'
        );
        const url = parseWithServiceError(
          z.url({ protocol: /^https$/ }).max(2048),
          ctx.input.webhookUrl,
          'Tally requires a valid HTTPS callback URL.'
        );
        if (ctx.input.webhookTargetIdentifier !== identifier(payload.formId))
          throw createApiServiceError('The Tally form does not match the discovered target.');
        const client = new Client(ctx.auth);
        const form = await client.getForm(payload.formId);
        if (form.id !== payload.formId || form.status !== 'PUBLISHED')
          throw createApiServiceError('The Tally form must still be published.');
        const signingSecret = randomBytes(32).toString('hex');
        const created = await client.createFormWebhook(payload.formId, url, signingSecret);
        const { id } = parseWithServiceError(
          receipt,
          created,
          'Tally did not return a usable webhook ID. Check the form for an orphaned webhook before retrying.'
        );
        const config = receipt.extend({
          url: z.literal(url),
          formId: z.literal(payload.formId),
          isEnabled: z.literal(true),
          eventTypes: z.tuple([z.literal(eventType)]),
          // Tally reserves this mask; null, a missing value, and other secrets
          // do not prove the generated secret was accepted.
          signingSecret: z.union([z.literal(signingSecret), z.literal('********')])
        });
        try {
          parseWithServiceError(
            config,
            await findFormWebhook(client, payload.formId, id),
            'Tally did not confirm the expected signed webhook settings.'
          );
        } catch (error) {
          await client.deleteFormWebhook(id);
          throw error;
        }
        return {
          webhookRegistrationIdentifier: id,
          webhookRegistrationPayload: { ...payload, webhookId: id, signingSecret }
        };
      },
      async webhookUnregister(ctx) {
        requireApiKey(ctx.auth);
        const saved = parseWithServiceError(
          registration,
          ctx.input.webhookRegistrationPayload,
          'Invalid saved Tally webhook.'
        );
        const client = new Client(ctx.auth);
        // A form-filtered list returns 404 if this key cannot access the saved form.
        const find = () => findFormWebhook(client, saved.formId, saved.webhookId);
        if (!(await find())) return;
        try {
          await client.deleteFormWebhook(saved.webhookId);
        } catch (error) {
          if (getUpstreamErrorStatus(error) !== 404 || (await find())) throw error;
        }
      }
    },
    async process(ctx) {
      const { request, webhookRegistrationPayload } = ctx.input;
      const skip = (reason: string, status: number, headers?: Record<string, string>) => {
        ctx.warn(`tally_webhook_${reason}`);
        return skipWebhook(`tally_webhook_${reason}`, { status, headers });
      };
      const parsed = registration.safeParse(webhookRegistrationPayload);
      if (!parsed.success) return skip('registration_invalid', 500);
      if (request.method !== 'POST') return skip('method_invalid', 405, { Allow: 'POST' });
      const signature = request.headers.get('tally-signature');
      if (!signature || !/^[A-Za-z0-9+/]{43}=$/.test(signature))
        return skip('signature_invalid', 401);
      let raw: Uint8Array;
      try {
        raw = new Uint8Array(await request.arrayBuffer());
      } catch {
        return skip('body_invalid', 400);
      }
      if (
        !verifyHmacSignature({
          secret: parsed.data.signingSecret,
          payload: raw,
          signature,
          digest: 'base64'
        })
      )
        return skip('signature_invalid', 401);
      let json: unknown;
      try {
        json = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        return skip('body_invalid', 400);
      }
      const header = envelope.safeParse(json);
      if (!header.success) return skip('payload_invalid', 400);
      if (header.data.eventType !== eventType) return skip('event_unsupported', 200);
      const event = eventSchema.safeParse(json);
      if (!event.success) return skip('payload_invalid', 400);
      if (event.data.data.formId !== parsed.data.formId) return skip('target_mismatch', 403);
      return {
        // Automatic webhook routing uses the target subscription.
        events: [{ payload: event.data, matchers: [], idempotencyKey: event.data.eventId }],
        response: { status: 200 }
      };
    }
  })
  .routingMatchers(async () => []) // Automatic webhook routing uses the target subscription.
  .build();

export const formSubmitted = SlateTrigger.create(spec, {
  key: 'form_submitted',
  name: 'Form Submitted'
})
  .authMethods(['api_key'])
  .triggerGroup(formSubmissions)
  .input(eventSchema)
  .output(outputSchema)
  .eventAttributes(['formId', 'submissionId', 'respondentId'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: 'form.submitted',
    id: input.eventId,
    output: { ...input.data, eventId: input.eventId }
  }))
  .build();
