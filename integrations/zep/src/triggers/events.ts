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

const registration = z.object({
  signingSecret: z
    .string()
    .regex(/^whsec_[A-Za-z0-9+/=_-]+$/)
    .describe('The endpoint signing secret from the Zep webhooks page, starting with whsec_.')
});
const envelope = z.object({
  event_name: z.string().min(1),
  project_uuid: z.string().min(1),
  completed_at: z.string().nullish(),
  episode_uuid: z.string().nullish(),
  batch_id: z.string().nullish(),
  source: z.string().nullish(),
  graph_type: z.string().nullish(),
  graph_uuid: z.string().nullish(),
  user_uuid: z.string().nullish(),
  graph_id: z.string().nullish(),
  user_id: z.string().nullish()
});
const eventSchema = envelope.extend({ deliveryId: z.string() });

export const zepEvents = triggerGroup(spec, {
  key: 'project_events',
  name: 'Project Events',
  description: 'Processing completions reported by a Zep Cloud project.',
  eventSchema
})
  .webhook({
    manualRegistration: {
      userConfigSchema: registration,
      fullConfigSchema: registration,
      setup: async ctx => ({
        webhookSetupDocument: [
          '1. In the Zep Dashboard, select the project that the connected API key belongs to and open **Webhooks**.',
          `2. Add an endpoint with the URL \`${ctx.input.webhookUrl}\` and subscribe to \`episode.processed\` and/or \`ingest.batch.completed\`.`,
          '3. Copy the endpoint signing secret and enter it here. Zep can take 5 to 10 minutes to apply the change.'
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
          'Enter the Zep webhook signing secret, starting with whsec_.'
        )
      })
    },
    // https://help.getzep.com/webhooks
    process: async ctx => {
      const skip = (reason: string, status: number) => {
        ctx.warn(`zep_webhook_${reason}`);
        return skipWebhook(`zep_webhook_${reason}`, { status, body: '' });
      };
      const saved = registration.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success) return skip('registration_invalid', 500);
      const { request } = ctx.input;
      if (request.method !== 'POST') return skip('method_invalid', 405);
      const id = request.headers.get('svix-id');
      const timestamp = request.headers.get('svix-timestamp') ?? '';
      const signatures = request.headers.get('svix-signature')?.split(/[\s]+/) ?? [];
      if (!id || !/^\d{1,12}$/.test(timestamp)) return skip('signature_invalid', 401);
      if (Math.abs(Date.now() / 1000 - Number(timestamp)) > 300)
        return skip('signature_stale', 401);
      const body = Buffer.from(await request.arrayBuffer());
      const payload = Buffer.concat([Buffer.from(`${id}.${timestamp}.`), body]);
      const secret = Buffer.from(saved.data.signingSecret.slice(6), 'base64');
      const verified = signatures.some(entry =>
        verifyHmacSignature({
          secret,
          payload,
          signature: entry.replace(/,$/, ''),
          digest: 'base64',
          prefix: 'v1,'
        })
      );
      if (!verified) return skip('signature_invalid', 401);
      let raw: unknown;
      try {
        raw = JSON.parse(body.toString('utf8'));
      } catch {
        return skip('body_invalid', 400);
      }
      // Other subscribed events have a different shape; rejecting them would disable the endpoint.
      const name = z.object({ event_name: z.string() }).safeParse(raw).data?.event_name;
      if (name && name !== 'episode.processed' && name !== 'ingest.batch.completed')
        return skip('event_ignored', 200);
      const event = envelope.safeParse(raw);
      if (!event.success) return skip('payload_invalid', 400);
      return {
        events: [
          {
            payload: { ...event.data, deliveryId: id },
            matchers: [{ projectUuid: event.data.project_uuid }],
            idempotencyKey: id
          }
        ],
        response: { status: 200, body: '' }
      };
    }
  })
  .routingMatchers(async ctx => {
    const client = new Client({ token: ctx.auth.token, baseUrl: ctx.config.baseUrl });
    const projectUuid = (await client.getProject()).project?.uuid;
    if (!projectUuid)
      throw createApiServiceError('Zep did not return project information for this API key.');
    return [{ projectUuid }];
  })
  .build();

export const episodeProcessed = SlateTrigger.create(spec, {
  key: 'episode_processed',
  name: 'Episode Processed',
  description: 'An episode finished processing and was added to a graph.'
})
  .triggerGroup(zepEvents)
  .input(eventSchema)
  .output(
    z.object({
      episodeId: z.string().describe('UUID of the processed episode.'),
      source: z.string().nullable().describe('Episode source type, such as text or message.'),
      graphType: z.string().nullable().describe('Either user or graph.'),
      graphId: z.string().nullable().describe('Graph identifier.'),
      userId: z.string().nullable().describe('User identifier for user graphs.'),
      completedAt: z.string().nullable()
    })
  )
  .eventAttributes(['episodeId', 'graphType'])
  .matches(value => {
    const { data } = eventSchema.safeParse(value);
    return data?.event_name === 'episode.processed' && !!data.episode_uuid;
  })
  .map(async ({ input }) => ({
    id: input.deliveryId,
    type: input.event_name,
    output: {
      episodeId: input.episode_uuid!,
      source: input.source ?? null,
      graphType: input.graph_type ?? null,
      // The tools address users and graphs by their assigned IDs; UUIDs are the fallback.
      // https://help.getzep.com/v3/webhooks
      graphId: input.graph_id ?? input.graph_uuid ?? null,
      userId: input.user_id ?? input.user_uuid ?? null,
      completedAt: input.completed_at ?? null
    }
  }))
  .build();

export const batchIngestionCompleted = SlateTrigger.create(spec, {
  key: 'batch_ingestion_completed',
  name: 'Batch Ingestion Completed',
  description: 'A batch ingestion finished processing.'
})
  .triggerGroup(zepEvents)
  .input(eventSchema)
  .output(z.object({ batchId: z.string(), completedAt: z.string().nullable() }))
  .eventAttributes(['batchId'])
  .matches(value => {
    const { data } = eventSchema.safeParse(value);
    return data?.event_name === 'ingest.batch.completed' && !!data.batch_id;
  })
  .map(async ({ input }) => ({
    id: input.deliveryId,
    type: input.event_name,
    output: { batchId: input.batch_id!, completedAt: input.completed_at ?? null }
  }))
  .build();
