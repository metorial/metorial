import {
  SlateTrigger,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from '@slates/provider';
import { spec } from '../spec';
import {
  typeformEnvelopeSchema,
  typeformEventSchema,
  typeformEventTypes,
  typeformOutputSchema
} from './event-schemas';
import { typeformAutoRegistration, typeformRegistrationSchema } from './registration';

export const formResponses = triggerGroup(spec, {
  key: 'form_responses',
  name: 'Form responses',
  description: 'Completed and partial responses to your Typeform forms.',
  eventSchema: typeformEventSchema
})
  .webhook({
    autoRegistration: typeformAutoRegistration,
    process: async ctx => {
      const { request, webhookRegistrationPayload } = ctx.input;
      const skip = (reason: string, status: number, headers?: Record<string, string>) => {
        const code = `typeform_webhook_${reason}`;
        ctx.warn({ message: code });
        return skipWebhook(code, { status, headers });
      };
      const saved = typeformRegistrationSchema.safeParse(webhookRegistrationPayload);
      if (!saved.success) return skip('registration_invalid', 500);
      if (request.method !== 'POST') return skip('method_invalid', 405, { Allow: 'POST' });
      const signature = request.headers.get('typeform-signature');
      if (!signature) return skip('signature_missing', 401);
      if (!/^sha256=[A-Za-z0-9+/]{43}=$/.test(signature))
        return skip('signature_invalid', 401);
      const raw = new Uint8Array(await request.arrayBuffer());
      if (
        !verifyHmacSignature({
          secret: saved.data.signingSecret,
          payload: raw,
          digest: 'base64',
          prefix: 'sha256=',
          signature
        })
      ) {
        return skip('signature_invalid', 401);
      }

      // Typeform signs only the body. Submission times are not delivery times; retries
      // can arrive much later. Deduplicate using the signed provider event ID instead.
      let payload: unknown;
      try {
        payload = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        return skip('json_invalid', 400);
      }
      const envelope = typeformEnvelopeSchema.safeParse(payload);
      if (!envelope.success) return skip('envelope_invalid', 400);
      if (!typeformEventTypes.some(type => type === envelope.data.event_type)) {
        return skip('event_unsupported', 200);
      }
      const event = typeformEventSchema.safeParse(payload);
      if (!event.success) return skip('envelope_invalid', 400);
      if (event.data.form_response.form_id !== saved.data.formId) {
        return skip('target_mismatch', 403);
      }
      // Automatic webhook deliveries are scoped to the saved form subscription.
      return {
        events: [{ payload: event.data, matchers: [], idempotencyKey: event.data.event_id }],
        response: { status: 200 }
      };
    }
  })
  .routingMatchers(async () => [])
  .build();

export const typeformTriggers = typeformEventTypes.map(type => {
  const partial = type === 'form_response_partial';
  return SlateTrigger.create(spec, {
    key: partial ? 'response_partially_submitted' : 'response_submitted',
    name: partial ? 'Response Partially Submitted' : 'Response Submitted',
    description: partial
      ? 'A respondent reaches a Partial Submit Point on a Typeform form.'
      : 'A respondent completes and submits a Typeform form.'
  })
    .triggerGroup(formResponses)
    .input(typeformEventSchema)
    .output(typeformOutputSchema)
    .eventAttributes(['formId', 'responseId'])
    .matches(payload => {
      const parsed = typeformEventSchema.safeParse(payload);
      return parsed.success && parsed.data.event_type === type;
    })
    .map(async ctx => {
      const event = ctx.input;
      const response = event.form_response;
      return {
        type: partial ? 'response.partially_submitted' : 'response.submitted',
        id: event.event_id,
        output: {
          eventId: event.event_id,
          formId: response.form_id,
          responseId: response.token,
          formTitle: response.definition?.title,
          submittedAt: response.submitted_at,
          stagedAt: response.staged_at,
          landedAt: response.landed_at,
          responseUrl: response.response_url,
          answers: response.answers ?? [],
          response
        }
      };
    })
    .build();
});
