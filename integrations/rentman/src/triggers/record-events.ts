import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { webhookFingerprint } from '../lib/webhook-identity';
import { spec } from '../spec';

const families = {
  project: ['Project', 'Subproject', 'ProjectRequest'],
  contact: ['Contact', 'ContactPerson'],
  financial: ['Factuur', 'Quotation', 'Contract']
} as const;
type Family = keyof typeof families;
const itemTypes: string[] = Object.values(families).flat();

const registration = z.object({
  webhookToken: z
    .string()
    .trim()
    .min(1)
    .describe('The token Rentman shows in the Webhooks section.')
});
const envelope = z.object({
  account: z.string(),
  eventType: z.enum(['create', 'update', 'delete']),
  itemType: z.string(),
  eventDate: z.string(),
  user: z.object({ id: z.number().nullish() }).passthrough().nullish(),
  items: z.array(
    z.union([
      z.number(),
      z.object({ id: z.number(), ref: z.string().nullish() }).passthrough()
    ])
  )
});
const eventSchema = z.object({
  account: z.string(),
  eventType: z.enum(['create', 'update', 'delete']),
  itemType: z.string(),
  eventDate: z.string(),
  userId: z.number().nullable(),
  itemId: z.number(),
  ref: z.string().nullable()
});

export const recordEvents = triggerGroup(spec, {
  key: 'record_events',
  name: 'Record Changes',
  description: 'Changes to projects, contacts, quotes, contracts and invoices.',
  eventSchema
})
  .webhook({
    manualRegistration: {
      userConfigSchema: registration,
      fullConfigSchema: registration,
      async setup({ input }) {
        return {
          webhookSetupDocument: [
            '1. In Rentman, open **Configuration**, select **Integrations**, scroll to **Webhooks** and select **Connect**.',
            `2. Enter \`${input.webhookUrl}\` as the URL and copy the token Rentman shows.`,
            '3. Enter that token in this setup and in the **Webhook Token** field of the Rentman connection.',
            '4. Complete this setup, then save the webhook in Rentman. Deliveries sent before setup is complete are rejected.'
          ].join('\n\n'),
          partialWebhookRegistrationPayload: {}
        };
      },
      async finish({ input }) {
        if (!input.webhookUrl.startsWith('https://'))
          throw createApiServiceError('Use an HTTPS destination for Rentman webhooks.');
        return {
          webhookRegistrationPayload: parseWithServiceError(
            registration,
            {
              ...input.partialWebhookRegistrationPayload,
              ...input.userWebhookRegistrationPayload
            },
            'Enter the webhook token shown in Rentman.'
          )
        };
      }
    },
    // https://support.rentman.io/hc/en-us/articles/15274709111826-Public-API-Webhooks
    async process(ctx) {
      const reject = (reason: string, status: number) =>
        skipWebhook(`rentman_webhook_${reason}`, { status });
      const saved = registration.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success) return reject('registration_invalid', 500);
      const request = ctx.input.request;
      if (request.method !== 'POST') return reject('method_invalid', 405);
      const raw = Buffer.from(await request.arrayBuffer());
      if (
        !verifyHmacSignature({
          secret: saved.data.webhookToken,
          signature: request.headers.get('digest') ?? '',
          payload: raw,
          algorithm: 'sha512',
          prefix: 'sha512=',
          digest: 'hex'
        })
      )
        return reject('signature_invalid', 401);
      let body: unknown;
      try {
        body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        return reject('body_invalid', 400);
      }
      const parsed = envelope.safeParse(body);
      if (!parsed.success) return reject('body_invalid', 400);
      const { items, user, ...event } = parsed.data;
      if (!itemTypes.includes(event.itemType)) return reject('event_unsupported', 200);
      const matcher = { webhookFingerprint: webhookFingerprint(saved.data.webhookToken) };
      return {
        events: items.map(item => {
          const itemId = typeof item === 'number' ? item : item.id;
          return {
            payload: {
              ...event,
              userId: user?.id ?? null,
              itemId,
              ref: typeof item === 'number' ? null : (item.ref ?? null)
            },
            matchers: [matcher],
            idempotencyKey: `${event.account}:${event.itemType}:${itemId}:${event.eventType}:${event.eventDate}`
          };
        }),
        response: { status: 200, body: '' }
      };
    }
  })
  .routingMatchers(async ({ auth }) =>
    auth.webhookFingerprint ? [{ webhookFingerprint: auth.webhookFingerprint }] : []
  )
  .build();

const changeTrigger = (family: Family, name: string, description: string) =>
  SlateTrigger.create(spec, { key: `${family}_changed`, name, description })
    .triggerGroup(recordEvents)
    .input(eventSchema)
    .output(eventSchema)
    .eventAttributes(['itemId', 'itemType', 'eventType'])
    .matches(value => {
      const parsed = eventSchema.safeParse(value);
      return (
        parsed.success &&
        (families[family] as readonly string[]).includes(parsed.data.itemType)
      );
    })
    .map(async ({ input }) => ({
      type: `${input.itemType.toLowerCase()}.${input.eventType}`,
      id: `${input.itemType}:${input.itemId}:${input.eventType}:${input.eventDate}`,
      output: input
    }))
    .build();

export const projectChanged = changeTrigger(
  'project',
  'Project Changed',
  'A project, subproject or project request was created, updated or deleted.'
);
export const contactChanged = changeTrigger(
  'contact',
  'Contact Changed',
  'A contact or contact person was created, updated or deleted.'
);
export const financialDocumentChanged = SlateTrigger.create(spec, {
  key: 'financial_document_changed',
  name: 'Financial Document Changed',
  description: 'An invoice, quote or contract was created, updated or deleted.'
})
  .triggerGroup(recordEvents)
  .input(eventSchema)
  .output(eventSchema)
  .eventAttributes(['itemId', 'itemType', 'eventType'])
  .matches(value => {
    const parsed = eventSchema.safeParse(value);
    return (
      parsed.success &&
      (families.financial as readonly string[]).includes(parsed.data.itemType)
    );
  })
  .map(async ({ input }) => ({
    type: `${input.itemType.toLowerCase()}.${input.eventType}`,
    id: `${input.itemType}:${input.itemId}:${input.eventType}:${input.eventDate}`,
    output: input
  }))
  .build();
