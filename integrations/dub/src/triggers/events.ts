import {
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

const definitions = [
  { type: 'link.created', key: 'link_created', name: 'Link Created' },
  { type: 'link.clicked', key: 'link_clicked', name: 'Link Clicked' },
  { type: 'lead.created', key: 'lead_created', name: 'Lead Created' },
  { type: 'sale.created', key: 'sale_created', name: 'Sale Created' }
] as const;

const text = z.string().nullish();
const link = z.object({
  id: z.string(),
  workspaceId: z.string().min(1),
  shortLink: text,
  url: text,
  domain: text,
  key: text
});
const eventSchema = z.object({
  id: z.string().min(1),
  event: z.enum(definitions.map(d => d.type)),
  createdAt: z.string(),
  data: z.record(z.string(), z.unknown())
});
const detail = z.object({
  eventName: text,
  click: z.object({ id: text, country: text, device: text, referer: text }).nullish(),
  customer: z.object({ id: text, externalId: text, name: text, email: text }).nullish(),
  sale: z.object({ amount: z.number().nullish(), currency: text, invoiceId: text }).nullish()
});
const outputSchema = z.object({
  eventId: z.string(),
  occurredAt: z.string(),
  workspaceId: z.string(),
  linkId: z.string(),
  shortLink: z.string().nullable(),
  destinationUrl: z.string().nullable(),
  eventName: z.string().nullable(),
  clickId: z.string().nullable(),
  country: z.string().nullable(),
  device: z.string().nullable(),
  referer: z.string().nullable(),
  customerId: z.string().nullable(),
  customerExternalId: z.string().nullable(),
  customerName: z.string().nullable(),
  customerEmail: z.string().nullable(),
  saleAmount: z.number().nullable().describe('Sale amount in the currency minor unit'),
  currency: z.string().nullable(),
  invoiceId: z.string().nullable()
});

// Links carry the password that protects their destination.
const withoutPassword = (value: unknown) => {
  if (!value || typeof value !== 'object') return value;
  const { password, ...rest } = value as Record<string, unknown>;
  return rest;
};
const redact = ({ link, ...data }: Record<string, unknown>) => ({
  ...(withoutPassword(data) as Record<string, unknown>),
  ...(link === undefined ? {} : { link: withoutPassword(link) })
});

const linkOf = (event: z.infer<typeof eventSchema>) =>
  link.safeParse(event.event === 'link.created' ? event.data : event.data.link);

const registration = z.object({
  signingSecret: z
    .string()
    .trim()
    .min(1)
    .describe('Signing secret from the Configuration tab of the Dub webhook.')
});

const reject = (reason: string, status: number) =>
  skipWebhook(`dub_webhook_${reason}`, { status, body: '' });

export const workspaceEvents = triggerGroup(spec, {
  key: 'workspace_events',
  name: 'Workspace Events',
  eventSchema
})
  .webhook({
    manualRegistration: {
      userConfigSchema: registration,
      fullConfigSchema: registration,
      async setup({ input }) {
        return {
          webhookSetupDocument: [
            '1. In Dub, open **Settings → Webhooks** and select **Create webhook** (Business plan or higher).',
            `2. Enter \`${input.webhookUrl}\` as the URL and select the events you want: \`link.created\`, \`link.clicked\`, \`lead.created\`, \`sale.created\`.`,
            '3. Create the webhook, open its **Configuration** tab and copy the signing secret.',
            '4. Enter that secret here to finish setup. Deliveries sent before setup completes are rejected.'
          ].join('\n\n'),
          partialWebhookRegistrationPayload: {}
        };
      },
      async finish({ input }) {
        return {
          webhookRegistrationPayload: parseWithServiceError(
            registration,
            input.userWebhookRegistrationPayload,
            'Enter the signing secret of the Dub webhook.'
          )
        };
      }
    },
    async process(ctx) {
      const { request, webhookRegistrationPayload } = ctx.input;
      const saved = registration.safeParse(webhookRegistrationPayload);
      if (!saved.success) return reject('registration_invalid', 500);
      if (request.method !== 'POST') return reject('method_invalid', 405);
      const signature = request.headers.get('dub-signature') ?? '';
      const raw = Buffer.from(await request.arrayBuffer());
      if (
        !/^[a-f0-9]{64}$/.test(signature) ||
        !verifyHmacSignature({
          secret: saved.data.signingSecret,
          signature,
          payload: raw,
          digest: 'hex'
        })
      )
        return reject('signature_invalid', 401);
      let body: unknown;
      try {
        body = JSON.parse(raw.toString('utf8'));
      } catch {
        return reject('body_invalid', 400);
      }
      const parsed = eventSchema.safeParse(body);
      if (!parsed.success) return reject('event_unsupported', 200);
      const linked = linkOf(parsed.data);
      if (!linked.success) return reject('body_invalid', 400);
      return {
        events: [
          {
            payload: { ...parsed.data, data: redact(parsed.data.data) },
            matchers: [{ workspaceId: linked.data.workspaceId }],
            idempotencyKey: parsed.data.id
          }
        ],
        response: { status: 200, body: '' }
      };
    }
  })
  .routingMatchers(async ({ auth }) => {
    const [first] = await new Client(auth).listLinks({ pageSize: 1 });
    if (!first?.workspaceId)
      throw createApiServiceError(
        'Create at least one Dub link in this workspace before enabling events.'
      );
    return [{ workspaceId: first.workspaceId }];
  })
  .build();

export const workspaceTriggers = definitions.map(({ type, key, name }) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(workspaceEvents)
    .input(eventSchema)
    .output(outputSchema)
    .eventAttributes(['linkId', 'workspaceId'])
    .matches(payload => eventSchema.safeParse(payload).data?.event === type)
    .map(async ({ input }) => {
      const linked = parseWithServiceError(
        link,
        input.event === 'link.created' ? input.data : input.data.link,
        'Dub sent an event without link details.'
      );
      const { click, customer, sale, eventName } = parseWithServiceError(
        detail,
        input.data,
        'Dub sent an invalid event.'
      );
      return {
        id: input.id,
        type,
        output: {
          eventId: input.id,
          occurredAt: input.createdAt,
          workspaceId: linked.workspaceId,
          linkId: linked.id,
          shortLink: linked.shortLink ?? null,
          destinationUrl: linked.url ?? null,
          eventName: eventName ?? null,
          clickId: click?.id ?? null,
          country: click?.country ?? null,
          device: click?.device ?? null,
          referer: click?.referer ?? null,
          customerId: customer?.id ?? null,
          customerExternalId: customer?.externalId ?? null,
          customerName: customer?.name ?? null,
          customerEmail: customer?.email ?? null,
          saleAmount: sale?.amount ?? null,
          currency: sale?.currency ?? null,
          invoiceId: sale?.invoiceId ?? null
        }
      };
    })
    .build()
);
