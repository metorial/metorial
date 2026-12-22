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
import { AbyssaleClient } from '../lib/client';
import { spec } from '../spec';

const types = ['NEW_BANNER', 'NEW_BANNER_BATCH', 'TEMPLATE_STATUS'] as const;
const registration = z.object({
  signingSecret: z
    .string()
    .trim()
    .startsWith('whsec_')
    .describe('Your Abyssale workspace webhook signing secret, starting with whsec_.')
});
const eventSchema = z.object({
  deliveryId: z.string(),
  eventType: z.enum(types),
  body: z.record(z.string(), z.unknown())
});
const envelope = z.object({ event_type: z.string().min(1) }).passthrough();

const matcher = (secret: string) => ({ signingSecretDigest: seenEntryKey(secret) });

export const workspaceEvents = triggerGroup(spec, {
  key: 'workspace_events',
  name: 'Workspace Events',
  description: 'Banner generation and design approval events from an Abyssale workspace.',
  eventSchema
})
  .webhook({
    manualRegistration: {
      userConfigSchema: registration,
      fullConfigSchema: registration,
      async setup({ input }) {
        return {
          webhookSetupDocument: [
            '1. Get your workspace signing secret: `curl -H "x-api-key: <your API key>" https://api.abyssale.com/signing-secret`. The first request turns on signing for the whole workspace.',
            '2. Enter the returned `secret` value here and complete this setup.',
            `3. In the Abyssale dashboard, create a webhook with the URL \`${input.webhookUrl}\` and select the banner, batch, and design status events you need.`,
            '4. If you rotate the signing secret, repeat this setup. To stop deliveries, delete the webhook in Abyssale.'
          ].join('\n\n'),
          partialWebhookRegistrationPayload: {}
        };
      },
      async finish({ input }) {
        if (!input.webhookUrl.startsWith('https://'))
          throw createApiServiceError('Use an HTTPS destination for Abyssale webhooks.');
        return {
          webhookRegistrationPayload: parseWithServiceError(
            registration,
            {
              ...input.partialWebhookRegistrationPayload,
              ...input.userWebhookRegistrationPayload
            },
            'Enter the workspace signing secret, starting with whsec_.'
          )
        };
      }
    },
    async process(ctx) {
      const reject = (reason: string, status: number) =>
        skipWebhook(`abyssale_webhook_${reason}`, { status });
      const saved = registration.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success) return reject('registration_invalid', 500);
      const request = ctx.input.request;
      if (request.method !== 'POST') return reject('method_invalid', 405);
      const parts = (request.headers.get('x-abyssale-signature') ?? '')
        .split(',')
        .map(part => part.trim());
      const timestamp = parts.find(part => part.startsWith('t='))?.slice(2) ?? '';
      if (!/^\d+$/.test(timestamp)) return reject('signature_invalid', 401);
      if (Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) > 300)
        return reject('signature_stale', 401);
      const raw = Buffer.from(await request.arrayBuffer());
      const signed = Buffer.concat([Buffer.from(`v1:webhook:${timestamp}.`), raw]);
      const valid = parts
        .filter(part => part.startsWith('v1='))
        .some(part =>
          verifyHmacSignature({
            secret: saved.data.signingSecret,
            payload: signed,
            signature: part.slice(3),
            digest: 'hex'
          })
        );
      if (!valid) return reject('signature_invalid', 401);
      let body: unknown;
      try {
        body = JSON.parse(raw.toString('utf8'));
      } catch {
        return reject('json_invalid', 400);
      }
      const parsed = envelope.safeParse(body);
      if (!parsed.success) return reject('payload_invalid', 400);
      const eventType = types.find(type => type === parsed.data.event_type);
      if (!eventType) return reject('event_unsupported', 200);
      const deliveryId =
        request.headers.get('x-abyssale-delivery-id') ?? seenEntryKey(raw.toString('utf8'));
      return {
        events: [
          {
            idempotencyKey: deliveryId,
            matchers: [matcher(saved.data.signingSecret)],
            payload: { deliveryId, eventType, body: parsed.data }
          }
        ],
        response: { status: 200 }
      };
    }
  })
  .routingMatchers(async ({ auth }) => [
    matcher(await new AbyssaleClient(auth).getSigningSecret())
  ])
  .build();

const banner = z.object({
  id: z.string(),
  file: z
    .object({
      type: z.string().nullish(),
      url: z.string().nullish(),
      cdn_url: z.string().nullish(),
      filename: z.string().nullish()
    })
    .nullish(),
  format: z
    .object({
      id: z.string().nullish(),
      width: z.number().nullish(),
      height: z.number().nullish()
    })
    .nullish(),
  template: z.object({ id: z.string().nullish(), name: z.string().nullish() }).nullish()
});

const toBanner = (value: z.infer<typeof banner>) => ({
  bannerId: value.id,
  fileType: value.file?.type ?? null,
  fileUrl: value.file?.url ?? null,
  cdnUrl: value.file?.cdn_url ?? null,
  fileName: value.file?.filename ?? null,
  formatId: value.format?.id ?? null,
  width: value.format?.width ?? null,
  height: value.format?.height ?? null,
  designId: value.template?.id ?? null,
  designName: value.template?.name ?? null
});

const bannerOutput = z.object({
  bannerId: z.string(),
  fileType: z.string().nullable(),
  fileUrl: z.string().nullable(),
  cdnUrl: z.string().nullable(),
  fileName: z.string().nullable(),
  formatId: z.string().nullable(),
  width: z.number().nullable(),
  height: z.number().nullable(),
  designId: z.string().nullable(),
  designName: z.string().nullable()
});

const is = (type: (typeof types)[number]) => (payload: unknown) =>
  (payload as { eventType?: unknown } | null)?.eventType === type;

export const bannerGenerated = SlateTrigger.create(spec, {
  key: 'banner_generated',
  name: 'Banner Generated',
  description:
    'A banner finished generating. Banners returned directly by a synchronous request are not included.'
})
  .triggerGroup(workspaceEvents)
  .input(eventSchema)
  .output(bannerOutput)
  .eventAttributes(['designId', 'formatId', 'fileType'])
  .matches(is('NEW_BANNER'))
  .map(async ({ input }) => ({
    type: 'banner.generated',
    id: input.deliveryId,
    output: toBanner(
      parseWithServiceError(banner, input.body, 'Abyssale sent an invalid banner event.')
    )
  }))
  .build();

export const bannerBatchCompleted = SlateTrigger.create(spec, {
  key: 'banner_batch_completed',
  name: 'Banner Batch Completed',
  description: 'An asynchronous multi-format generation request finished.'
})
  .triggerGroup(workspaceEvents)
  .input(eventSchema)
  .output(
    z.object({
      generationRequestId: z.string(),
      banners: z.array(bannerOutput),
      errors: z.array(z.record(z.string(), z.unknown()))
    })
  )
  .eventAttributes(['generationRequestId'])
  .matches(is('NEW_BANNER_BATCH'))
  .map(async ({ input }) => {
    const body = parseWithServiceError(
      z.object({
        generation_request_id: z.string(),
        banners: z.array(banner).nullish(),
        errors: z.array(z.record(z.string(), z.unknown())).nullish()
      }),
      input.body,
      'Abyssale sent an invalid batch event.'
    );
    return {
      type: 'banner_batch.completed',
      id: input.deliveryId,
      output: {
        generationRequestId: body.generation_request_id,
        banners: (body.banners ?? []).map(toBanner),
        errors: body.errors ?? []
      }
    };
  })
  .build();

export const designStatusUpdated = SlateTrigger.create(spec, {
  key: 'design_status_updated',
  name: 'Design Status Updated',
  description: 'The approval status of a design changed, for example to approved or rejected.'
})
  .triggerGroup(workspaceEvents)
  .input(eventSchema)
  .output(
    z.object({
      designId: z.string(),
      name: z.string().nullable(),
      status: z.string(),
      statusUpdatedAt: z.union([z.string(), z.number()]).nullable()
    })
  )
  .eventAttributes(['designId', 'status'])
  .matches(is('TEMPLATE_STATUS'))
  .map(async ({ input }) => {
    const body = parseWithServiceError(
      z.object({
        id: z.string(),
        name: z.string().nullish(),
        status: z.string(),
        status_updated_at: z.union([z.string(), z.number()]).nullish()
      }),
      input.body,
      'Abyssale sent an invalid design status event.'
    );
    return {
      type: 'design.status_updated',
      id: input.deliveryId,
      output: {
        designId: body.id,
        name: body.name ?? null,
        status: body.status,
        statusUpdatedAt: body.status_updated_at ?? null
      }
    };
  })
  .build();
