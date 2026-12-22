import { Buffer } from 'node:buffer';
import {
  createApiServiceError,
  SlateTrigger,
  type SlateWebhookHttpResponseInit,
  seenEntryKey,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const decodeKey = (secret: string) => Buffer.from(secret.slice('whsec_'.length), 'base64');
const configSchema = z.object({
  signingSecret: z
    .string()
    .max(256)
    .regex(/^whsec_[A-Za-z0-9+/]+={0,2}$/)
    .refine(secret => {
      const key = decodeKey(secret);
      return (
        key.length >= 16 &&
        `whsec_${key.toString('base64').replace(/=+$/, '')}` === secret.replace(/=+$/, '')
      );
    })
    .describe('Default webhook signing secret for the Replicate user or organization.')
});
const id = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const terminal = z.enum(['succeeded', 'failed', 'canceled', 'aborted']);
const timestamp = z.iso.datetime({ offset: true });
const envelope = z.object({
  id,
  status: z.enum(['starting', 'processing', ...terminal.options]),
  model: z.string().min(1),
  version: z.string().nullish(),
  created_at: timestamp,
  completed_at: timestamp.nullish(),
  urls: z.object({ get: z.string() })
});
const outputSchema = z.object({
  runId: id,
  status: terminal,
  model: z.string(),
  version: z.string().optional(),
  createdAt: timestamp,
  completedAt: timestamp.optional()
});
const kindSchema = z.enum(['prediction', 'training']);
const eventSchema = outputSchema.extend({ kind: kindSchema });
const matcher = (secret: string) => ({
  accountSigningKey: seenEntryKey(decodeKey(secret).toString('base64'))
});
const eventId = (kind: string, id: string) => `replicate:${kind}:${id}:finished`;
const success = { status: 200, body: '' };
const invalidSecret = () =>
  createApiServiceError(
    'Enter the default Replicate webhook signing secret for your account.'
  );

export const runEvents = triggerGroup(spec, {
  key: 'run_events',
  name: 'Run Events',
  description:
    'Receive final outcomes for predictions and trainings created with your webhook URL.',
  eventSchema
})
  .routingMatchers(async ctx => {
    const secret = await new Client(ctx.auth).getWebhookSigningSecret();
    const parsed = configSchema.safeParse({ signingSecret: secret?.key });
    if (!parsed.success) throw invalidSecret();
    return [matcher(parsed.data.signingSecret)];
  })
  .webhook({
    manualRegistration: {
      userConfigSchema: configSchema,
      fullConfigSchema: configSchema,
      setup: async ctx => ({
        webhookSetupDocument: [
          '1. Use Get Webhook Signing Secret with the API token for your Replicate user or organization.',
          '2. Enter that signing secret and save this setup before creating any watched runs.',
          `3. When creating a prediction or training, set its webhook URL to \`${ctx.input.webhookUrl}\` and choose the \`completed\` webhook event. Existing runs cannot be subscribed.`
        ].join('\n'),
        partialWebhookRegistrationPayload: {}
      }),
      finish: async ctx => {
        const parsed = configSchema.safeParse(ctx.input.userWebhookRegistrationPayload);
        if (!parsed.success) throw invalidSecret();
        return { webhookRegistrationPayload: parsed.data };
      }
    },
    process: async ctx => {
      const reject = (reason: string, response: SlateWebhookHttpResponseInit) => {
        const code = `replicate_webhook_${reason}`;
        ctx.warn(code);
        return skipWebhook(code, response);
      };
      const config = configSchema.safeParse(ctx.input.webhookRegistrationPayload);
      if (!config.success) return reject('registration_invalid', { status: 500 });
      const { request } = ctx.input;
      if (request.method !== 'POST')
        return reject('method_not_allowed', { status: 405, headers: { allow: 'POST' } });

      const delivery = request.headers.get('webhook-id');
      const attempt = request.headers.get('webhook-timestamp');
      const signatures = request.headers.get('webhook-signature');
      if (!delivery || !attempt || !signatures)
        return reject('signature_missing', { status: 401 });
      if (!/^[\w-]{1,128}$/.test(delivery) || !/^[0-9]{1,12}$/.test(attempt))
        return reject('signature_malformed', { status: 401 });
      const candidates = signatures
        .split(' ')
        .filter(value => /^v1,[A-Za-z0-9+/]{43}=$/.test(value));
      if (!candidates.length) return reject('signature_malformed', { status: 401 });
      if (Math.abs(Math.floor(Date.now() / 1000) - Number(attempt)) > 300)
        return reject('signature_stale', { status: 401 });

      const body = Buffer.from(await request.arrayBuffer());
      const signed = Buffer.concat([Buffer.from(`${delivery}.${attempt}.`), body]);
      const { signingSecret } = config.data;
      if (
        !candidates.some(signature =>
          verifyHmacSignature({
            secret: decodeKey(signingSecret),
            payload: signed,
            digest: 'base64',
            prefix: 'v1,',
            signature
          })
        )
      ) {
        return reject('signature_invalid', { status: 401 });
      }

      let raw: unknown;
      try {
        raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body));
      } catch {
        return reject('body_invalid', { status: 400 });
      }
      const parsed = envelope.safeParse(raw);
      if (!parsed.success) return reject('payload_invalid', { status: 400 });
      const run = parsed.data;
      const runKind =
        run.urls.get === `https://api.replicate.com/v1/predictions/${run.id}`
          ? 'prediction'
          : run.urls.get === `https://api.replicate.com/v1/trainings/${run.id}`
            ? 'training'
            : null;
      if (!runKind) return reject('run_identity_invalid', { status: 403 });
      const status = terminal.safeParse(run.status);
      if (!status.success) return reject('not_terminal', success);

      return {
        response: success,
        events: [
          {
            payload: {
              kind: runKind,
              runId: run.id,
              status: status.data,
              model: run.model,
              version: run.version ?? undefined,
              createdAt: run.created_at,
              completedAt: run.completed_at ?? undefined
            },
            matchers: [matcher(signingSecret)],
            idempotencyKey: eventId(runKind, run.id)
          }
        ]
      };
    }
  })
  .build();

const finished = (kind: z.infer<typeof kindSchema>, name: string) => {
  const input = outputSchema.extend({ kind: z.literal(kind) });
  return SlateTrigger.create(spec, {
    key: `${kind}_finished`,
    name,
    description: `A ${kind} succeeded, failed, was canceled, or was aborted.`
  })
    .triggerGroup(runEvents)
    .input(input)
    .output(outputSchema)
    .eventAttributes(['runId', 'model', 'status'])
    .matches(value => input.safeParse(value).success)
    .map(async ctx => ({
      id: eventId(kind, ctx.input.runId),
      type: `${kind}.finished`,
      output: outputSchema.parse(ctx.input)
    }))
    .build();
};

export const predictionFinished = finished('prediction', 'Prediction Finished');
export const trainingFinished = finished('training', 'Training Finished');
