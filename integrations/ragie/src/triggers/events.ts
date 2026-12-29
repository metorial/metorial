import {
  parseWithServiceError,
  SlateTrigger,
  seenEntryKey,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { spec } from '../spec';

const registration = z.object({
  signingSecret: z
    .string()
    .trim()
    .min(1)
    .describe('The signing secret shown in the Ragie webhooks page.')
});
const envelope = z.object({
  type: z.string().min(1),
  payload: z.record(z.string(), z.unknown()),
  nonce: z.string().min(1)
});
const documentPayload = z.object({
  document_id: z.string(),
  status: z.string(),
  external_id: z.string().nullish(),
  partition: z.string().nullish(),
  sync_id: z.string().nullish(),
  metadata: z.record(z.string(), z.unknown()).nullish()
});
const syncPayload = z.object({
  connection_id: z.string(),
  sync_id: z.string(),
  partition: z.string().nullish(),
  connection_metadata: z.record(z.string(), z.unknown()).nullish()
});

export const ragieEvents = triggerGroup(spec, {
  key: 'document_events',
  name: 'Document Events',
  description: 'Document processing and connection sync events from Ragie.',
  eventSchema: envelope
})
  .webhook({
    manualRegistration: {
      userConfigSchema: registration,
      fullConfigSchema: registration,
      setup: async ctx => ({
        webhookSetupDocument: [
          '1. In Ragie, open **Webhooks** and add an endpoint with the URL below.',
          `   \`${ctx.input.webhookUrl}\``,
          '2. Copy the signing secret and enter it here. Enter the same secret in the optional **Webhook Signing Secret** field of the Ragie connection.',
          '3. Finish this setup before sending a test event from Ragie.'
        ].join('\n'),
        partialWebhookRegistrationPayload: {}
      }),
      finish: async ctx => ({
        webhookRegistrationPayload: parseWithServiceError(
          registration,
          {
            ...ctx.input.partialWebhookRegistrationPayload,
            ...ctx.input.userWebhookRegistrationPayload
          },
          'Enter the Ragie webhook signing secret.'
        )
      })
    },
    // https://docs.ragie.ai/docs/webhooks
    // https://github.com/ragieai/python-webhook-example
    process: async ctx => {
      const skip = (reason: string, status: number) => {
        ctx.warn(`ragie_webhook_${reason}`);
        return skipWebhook(`ragie_webhook_${reason}`, { status, body: '' });
      };
      const saved = registration.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success) return skip('registration_invalid', 500);
      const { request } = ctx.input;
      if (request.method !== 'POST') return skip('method_invalid', 405);
      const body = Buffer.from(await request.arrayBuffer());
      const signature = request.headers.get('x-signature') ?? '';
      const { signingSecret } = saved.data;
      if (
        !verifyHmacSignature({
          secret: signingSecret,
          payload: body,
          signature,
          digest: 'hex'
        })
      )
        return skip('signature_invalid', 401);
      let raw: unknown;
      try {
        raw = JSON.parse(body.toString('utf8'));
      } catch {
        return skip('body_invalid', 400);
      }
      const event = envelope.safeParse(raw);
      if (!event.success) return skip('payload_invalid', 400);
      return {
        events: [
          {
            payload: event.data,
            matchers: [{ secretDigest: seenEntryKey(signingSecret) }],
            idempotencyKey: event.data.nonce
          }
        ],
        response: { status: 200, body: '' }
      };
    }
  })
  .routingMatchers(async ctx =>
    ctx.auth.webhookSecretDigest ? [{ secretDigest: ctx.auth.webhookSecretDigest }] : []
  )
  .build();

export const documentStatusChanged = SlateTrigger.create(spec, {
  key: 'document_status_changed',
  name: 'Document Status Changed',
  description: 'A document processing status changed, for example to indexed, ready or failed.'
})
  .triggerGroup(ragieEvents)
  .input(envelope)
  .output(
    z.object({
      documentId: z.string(),
      status: z
        .string()
        .describe(
          'Processing status: indexed, keyword_indexed, refined, ready, failed or paused_insufficient_credits.'
        ),
      externalId: z.string().nullable(),
      partition: z.string().nullable(),
      syncId: z.string().nullable(),
      metadata: z.record(z.string(), z.unknown())
    })
  )
  .eventAttributes(['status', 'partition'])
  .matches(value => {
    const { data } = envelope.safeParse(value);
    return (
      data?.type === 'document_status_updated' &&
      documentPayload.safeParse(data.payload).success
    );
  })
  .map(async ({ input }) => {
    const data = documentPayload.parse(input.payload);
    return {
      id: input.nonce,
      type: `document.${data.status}`,
      output: {
        documentId: data.document_id,
        status: data.status,
        externalId: data.external_id ?? null,
        partition: data.partition ?? null,
        syncId: data.sync_id ?? null,
        metadata: data.metadata ?? {}
      }
    };
  })
  .build();

export const connectionSyncFinished = SlateTrigger.create(spec, {
  key: 'connection_sync_finished',
  name: 'Connection Sync Finished',
  description: 'A sync of a connected data source finished.'
})
  .triggerGroup(ragieEvents)
  .input(envelope)
  .output(
    z.object({
      connectionId: z.string(),
      syncId: z.string(),
      partition: z.string().nullable(),
      connectionMetadata: z.record(z.string(), z.unknown())
    })
  )
  .eventAttributes(['connectionId', 'partition'])
  .matches(value => {
    const { data } = envelope.safeParse(value);
    return (
      data?.type === 'connection_sync_finished' && syncPayload.safeParse(data.payload).success
    );
  })
  .map(async ({ input }) => {
    const data = syncPayload.parse(input.payload);
    return {
      id: input.nonce,
      type: 'connection.sync_finished',
      output: {
        connectionId: data.connection_id,
        syncId: data.sync_id,
        partition: data.partition ?? null,
        connectionMetadata: data.connection_metadata ?? {}
      }
    };
  })
  .build();
