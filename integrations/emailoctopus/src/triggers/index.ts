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

const types = [
  'contact.created',
  'contact.updated',
  'contact.deleted',
  'contact.bounced',
  'contact.clicked',
  'contact.complained',
  'contact.opened',
  'contact.unsubscribed'
] as const;
const uuid = z.string().regex(/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i);
const registration = z.object({
  signingSecret: z
    .string()
    .trim()
    .min(1)
    .describe('Signing secret for this EmailOctopus webhook endpoint.')
});
const identity = (listId: string) => ({ listId: listId.toLowerCase() });
const envelope = z.object({ type: z.string().min(1) }).passthrough();
const batchSchema = z.array(z.unknown()).max(1000);
const eventSchema = envelope.extend({
  type: z.enum(types),
  id: uuid,
  list_id: uuid,
  contact_id: uuid,
  occurred_at: z.iso.datetime({ offset: true }),
  contact_email_address: z.string().min(1),
  contact_status: z.string().optional(),
  contact_fields: z.record(z.string(), z.unknown()).optional(),
  contact_tags: z.array(z.string()).optional(),
  campaign_id: uuid.optional(),
  automation_id: uuid.optional(),
  automation_email_id: uuid.optional(),
  url: z.string().optional(),
  bounce_type: z.string().optional()
});
const outputSchema = z.object({
  eventId: uuid,
  listId: uuid,
  contactId: uuid,
  emailAddress: z.string(),
  occurredAt: z.string(),
  status: z.string().optional(),
  fields: z.record(z.string(), z.unknown()).optional(),
  tags: z.array(z.string()).optional(),
  campaignId: uuid.optional(),
  automationId: uuid.optional(),
  automationEmailId: uuid.optional(),
  clickedUrl: z.string().optional(),
  bounceType: z.string().optional()
});

export const contactEvents = triggerGroup(spec, {
  key: 'contact_events',
  name: 'Contact Events',
  eventSchema
})
  .webhook({
    manualRegistration: {
      userConfigSchema: registration,
      fullConfigSchema: registration,
      async setup(ctx) {
        return {
          webhookSetupDocument: [
            '1. In the EmailOctopus webhook dashboard, open the same team that issued the connected API key. EmailOctopus allows two endpoints per team.',
            `2. Add \`${ctx.input.webhookUrl}\` as the HTTPS endpoint. If the dashboard lets you save with delivery inactive, do that. Otherwise, only stage it if you can keep the selected events from occurring during setup. Copy this endpoint’s unique secret from the dashboard.`,
            '3. Submit the signing secret here to finish registration. This URL cannot receive deliveries or tests until registration is complete. Only then enable delivery if it was inactive, and produce a contact or engagement event you selected to verify receipt.',
            'EmailOctopus does not document disabled drafts or a pre-save test. If the dashboard requires a successful request before showing the secret, or you cannot prevent deliveries during setup, stop and contact EmailOctopus support. See [EmailOctopus webhooks](https://help.emailoctopus.com/article/314-webhooks).'
          ].join('\n\n'),
          partialWebhookRegistrationPayload: {}
        };
      },
      async finish(ctx) {
        return {
          webhookRegistrationPayload: parseWithServiceError(
            registration,
            ctx.input.userWebhookRegistrationPayload,
            'Provide the signing secret for the EmailOctopus webhook endpoint.'
          )
        };
      }
    },
    async process(ctx) {
      const { request, webhookRegistrationPayload } = ctx.input;
      const reject = (reason: string, status: number, headers?: Record<string, string>) => {
        const code = `emailoctopus_webhook_${reason}`;
        ctx.warn(code);
        return skipWebhook(code, { status, headers, body: '' });
      };
      const saved = registration.safeParse(webhookRegistrationPayload);
      if (!saved.success) return reject('registration_invalid', 500);
      if (request.method !== 'POST') return reject('method_invalid', 405, { Allow: 'POST' });
      const signature = request.headers.get('EmailOctopus-Signature');
      if (!signature || !/^sha256=[a-f0-9]{64}$/.test(signature))
        return reject('signature_format', 401);
      const raw = new Uint8Array(await request.arrayBuffer());
      // The endpoint-specific key is the documented delivery identity. The
      // signed envelope has no endpoint/team ID or signature timestamp.
      if (
        !verifyHmacSignature({
          secret: saved.data.signingSecret,
          payload: raw,
          signature,
          digest: 'hex',
          prefix: 'sha256='
        })
      )
        return reject('signature_invalid', 401);
      let body: unknown;
      try {
        body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        return reject('body_invalid', 400);
      }
      const batch = batchSchema.safeParse(body);
      if (!batch.success) return reject('envelope_invalid', 400);
      const events: {
        payload: z.infer<typeof eventSchema>;
        idempotencyKey: string;
        matchers: ReturnType<typeof identity>[];
      }[] = [];
      const seen = new Set<string>();
      let invalidEntries = 0;
      for (const item of batch.data) {
        const entry = envelope.safeParse(item);
        if (entry.success && !eventSchema.shape.type.safeParse(entry.data.type).success)
          continue;
        const event = eventSchema.safeParse(item);
        if (!event.success) {
          invalidEntries++;
          continue;
        }
        const idempotencyKey = event.data.id.toLowerCase();
        if (seen.has(idempotencyKey)) continue;
        seen.add(idempotencyKey);
        events.push({
          payload: event.data,
          matchers: [identity(event.data.list_id)],
          idempotencyKey
        });
      }
      if (invalidEntries) {
        if (!events.length) return reject('envelope_invalid', 400);
        // A bad event in a batch must not discard its valid siblings.
        ctx.warn('emailoctopus_webhook_batch_entry_invalid');
      }
      if (!events.length && batch.data.length) return reject('event_unsupported', 200);
      return { events, response: { status: 200, body: '' } };
    }
  })
  .routingMatchers(async ctx => {
    const client = new Client(ctx.auth);
    const cursors = new Set<string>();
    const ids = new Set<string>();
    let after: string | undefined;
    for (let page = 0; page < 20; page++) {
      const result = await client.getLists(after, 100);
      for (const list of result.data) ids.add(identity(list.listId).listId);
      if (!result.pagingNext) return [...ids].map(identity);
      assertNewPageToken(cursors, result.pagingNext, () =>
        createApiServiceError('EmailOctopus returned a repeated list pagination cursor.')
      );
      after = result.pagingNext;
    }
    throw createApiServiceError('EmailOctopus list discovery exceeded 20 pages.');
  })
  .build();

export const contactTriggers = types.map(type =>
  SlateTrigger.create(spec, {
    key: type.replace('.', '_'),
    name: `Contact ${type.slice('contact.'.length).replace(/^./, c => c.toUpperCase())}`
  })
    .triggerGroup(contactEvents)
    .input(eventSchema)
    .output(outputSchema)
    .eventAttributes(['listId', 'contactId', 'campaignId', 'automationId', 'status'])
    .matches(payload => eventSchema.safeParse(payload).data?.type === type)
    .map(async ({ input }) => ({
      type,
      id: input.id.toLowerCase(),
      output: {
        eventId: input.id,
        listId: input.list_id,
        contactId: input.contact_id,
        emailAddress: input.contact_email_address,
        occurredAt: input.occurred_at,
        status: input.contact_status,
        fields: input.contact_fields,
        tags: input.contact_tags,
        campaignId: input.campaign_id,
        automationId: input.automation_id,
        automationEmailId: input.automation_email_id,
        clickedUrl: input.url,
        bounceType: input.bounce_type
      }
    }))
    .build()
);
