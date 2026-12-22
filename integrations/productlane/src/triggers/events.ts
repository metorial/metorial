import { Buffer } from 'node:buffer';
import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  seenEntryKey,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { newKeyHint } from '../lib/client';
import { spec } from '../spec';

const userConfig = z.object({
  apiKey: z
    .string()
    .trim()
    .min(1)
    .describe('The same Productlane API key that the connection uses.'),
  signingSecret: z.string().trim().min(1).describe('The signing secret of the webhook.')
});
const registration = z.object({ signingSecret: z.string().min(1), connection: z.string() });
const envelope = z.object({
  id: z.string().min(1),
  type: z.string().min(1),
  created_at: z.string().min(1),
  data: z.record(z.string(), z.unknown())
});
const eventSchema = envelope.extend({ type: z.enum(['thread.created', 'contact.created']) });
const matcher = (connection: string) => ({ connection });
const text = z.string().nullish().catch(undefined);
const person = z
  .object({ id: text, email: text, name: text, company_id: text })
  .nullish()
  .catch(undefined);

export const productlaneEvents = triggerGroup(spec, {
  key: 'workspace_events',
  name: 'Workspace Events',
  description: 'New support threads and contacts in a Productlane workspace.',
  eventSchema
})
  .webhook({
    manualRegistration: {
      userConfigSchema: userConfig,
      fullConfigSchema: registration,
      async setup({ input }) {
        return {
          webhookSetupDocument: [
            '1. In Productlane, open **Settings → Integrations → API → Webhooks** and create a webhook.',
            `2. Use this URL: \`${input.webhookUrl}\``,
            '3. Subscribe to `thread.*` and `contact.*`, save, and copy the signing secret.',
            '4. Enter the signing secret and the API key of this connection to finish the setup. Deliveries sent before the setup is finished are rejected.',
            'If you replace the API key of the connection, set up the webhook again.'
          ].join('\n\n'),
          partialWebhookRegistrationPayload: {}
        };
      },
      async finish({ input }) {
        const { apiKey, signingSecret } = parseWithServiceError(
          userConfig,
          input.userWebhookRegistrationPayload,
          'Enter the webhook signing secret and the Productlane API key.'
        );
        if (apiKey.startsWith('pl_v1_')) throw createApiServiceError(newKeyHint);
        return {
          webhookRegistrationPayload: { signingSecret, connection: seenEntryKey(apiKey) }
        };
      }
    },
    async process(ctx) {
      const { request, webhookRegistrationPayload } = ctx.input;
      const skip = (reason: string, status: number) => {
        const code = `productlane_webhook_${reason}`;
        ctx.warn(code);
        return skipWebhook(code, { status, body: '' });
      };
      const saved = registration.safeParse(webhookRegistrationPayload);
      if (!saved.success) return skip('registration_invalid', 500);
      if (request.method !== 'POST') return skip('method_invalid', 405);
      const header = /^t=(\d+),v1=([a-f0-9]{64})$/.exec(
        request.headers.get('productlane-signature') ?? ''
      );
      if (!header) return skip('signature_invalid', 401);
      const [, timestamp, signature] = header;
      if (Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) > 300)
        return skip('signature_stale', 401);
      const raw = Buffer.from(await request.arrayBuffer());
      if (
        !verifyHmacSignature({
          secret: saved.data.signingSecret,
          signature: signature!,
          payload: Buffer.concat([Buffer.from(`${timestamp}.`), raw]),
          digest: 'hex'
        })
      )
        return skip('signature_invalid', 401);
      let body: unknown;
      try {
        body = JSON.parse(raw.toString('utf8'));
      } catch {
        return skip('json_invalid', 400);
      }
      const parsed = envelope.safeParse(body);
      if (!parsed.success) return skip('envelope_invalid', 400);
      const event = eventSchema.safeParse(parsed.data);
      if (!event.success) return skip('event_unsupported', 200);
      return {
        events: [
          {
            payload: event.data,
            matchers: [matcher(saved.data.connection)],
            idempotencyKey: event.data.id
          }
        ],
        response: { status: 200, body: '' }
      };
    }
  })
  .routingMatchers(async ({ auth }) => [matcher(seenEntryKey(auth.token))])
  .build();

const threadOutput = z.object({
  threadId: z.string(),
  title: z.string().optional(),
  text: z.string().optional(),
  status: z.string().optional(),
  origin: z.string().optional(),
  contactId: z.string().optional(),
  contactEmail: z.string().optional(),
  contactName: z.string().optional(),
  companyId: z.string().optional(),
  createdAt: z.string().optional()
});

export const threadCreated = SlateTrigger.create(spec, {
  key: 'thread_created',
  name: 'Thread Created',
  description: 'A new support thread or feedback item arrived on any channel.'
})
  .triggerGroup(productlaneEvents)
  .input(eventSchema)
  .output(threadOutput)
  .eventAttributes(['threadId', 'status', 'origin'])
  .matches(value => eventSchema.safeParse(value).data?.type === 'thread.created')
  .map(async ({ input }) => {
    const data = input.data;
    const contact = person.parse(data.contact);
    const company = person.parse(data.company);
    return {
      type: input.type,
      id: input.id,
      output: {
        threadId: parseWithServiceError(
          z.string().min(1),
          data.id,
          'Productlane sent a thread without an ID.'
        ),
        title: text.parse(data.title) ?? undefined,
        text: text.parse(data.text) ?? undefined,
        status: text.parse(data.status) ?? undefined,
        origin: text.parse(data.origin) ?? undefined,
        contactId: contact?.id ?? undefined,
        contactEmail: contact?.email ?? undefined,
        contactName: contact?.name ?? undefined,
        companyId: company?.id ?? undefined,
        createdAt: text.parse(data.created_at) ?? undefined
      }
    };
  })
  .build();

export const contactCreated = SlateTrigger.create(spec, {
  key: 'contact_created',
  name: 'Contact Created',
  description: 'A contact was created.'
})
  .triggerGroup(productlaneEvents)
  .input(eventSchema)
  .output(
    z.object({
      contactId: z.string(),
      email: z.string().optional(),
      name: z.string().optional(),
      companyId: z.string().optional(),
      createdAt: z.string().optional()
    })
  )
  .eventAttributes(['contactId', 'companyId'])
  .matches(value => eventSchema.safeParse(value).data?.type === 'contact.created')
  .map(async ({ input }) => {
    const data = input.data;
    const contactId = data.id;
    if (typeof contactId !== 'string' || !contactId)
      throw createApiServiceError('Productlane sent a contact without an ID.');
    return {
      type: input.type,
      id: input.id,
      output: {
        contactId,
        email: text.parse(data.email) ?? undefined,
        name: text.parse(data.name) ?? undefined,
        companyId: text.parse(data.company_id) ?? undefined,
        createdAt: text.parse(data.created_at) ?? undefined
      }
    };
  })
  .build();
