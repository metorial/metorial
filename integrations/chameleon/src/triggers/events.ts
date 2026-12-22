import {
  createApiServiceError,
  createHmacSignature,
  getUpstreamErrorStatus,
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { ChameleonClient } from '../lib/client';
import { spec } from '../spec';

const topic = 'response.finished';
const id = z.string().regex(/^[a-f0-9]{24}$/);
const accountSchema = z.object({ account: z.object({ id }) });
const targetSchema = z.object({ accountId: id });
const hookSchema = z.object({ id });
const registrationSchema = targetSchema.extend({
  hookId: id,
  signingSecret: z.string().min(1)
});
const eventSchema = z.object({
  id,
  kind: z.string().min(1),
  sent_at: z.iso.datetime({ offset: true }),
  data: z.record(z.string(), z.unknown())
});
const models = z
  .object({
    response: z
      .object({
        id,
        survey_id: id,
        profile_id: id.nullish(),
        finished_at: z.iso.datetime({ offset: true })
      })
      .passthrough(),
    survey: hookSchema.passthrough().optional(),
    profile: hookSchema.passthrough().nullish()
  })
  .passthrough();
const surveyEventSchema = eventSchema.extend({ kind: z.literal(topic), data: models });

// Chameleon does not return the outgoing signing secret or offer a signed
// preflight, and process only runs once a registration exists. Partition
// sharing by account and supplied secret without putting the secret in the ID.
const targetIdentity = (accountId: string, signingSecret: string) =>
  `${accountId}:${createHmacSignature({
    secret: signingSecret,
    payload: `chameleon:survey-events:target:${accountId}`,
    digest: 'hex'
  })}`;

async function getAccountId(client: ChameleonClient) {
  return parseWithServiceError(
    accountSchema,
    await client.getAccount(),
    'Chameleon did not return a valid account ID.'
  ).account.id;
}

async function removeHook(client: ChameleonClient, hookId: string) {
  const removed = parseWithServiceError(
    z.object({ webhook: hookSchema }),
    await client.deleteWebhook(hookId),
    'Chameleon did not confirm webhook removal.'
  );
  if (removed.webhook.id !== hookId)
    throw createApiServiceError('Chameleon confirmed removal of a different webhook.');
}

export const surveyEvents = triggerGroup(spec, {
  key: 'survey_events',
  name: 'Survey Events',
  eventSchema
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        if (ctx.input.pageToken !== null)
          throw createApiServiceError('Invalid Chameleon target page token.');
        if (!ctx.auth.webhookSigningSecret)
          throw createApiServiceError(
            'Add the Chameleon webhook signing secret to this connection to receive survey events.'
          );
        const accountId = await getAccountId(new ChameleonClient(ctx.auth.token));
        return {
          targets: [
            {
              webhookTargetIdentifier: targetIdentity(
                accountId,
                ctx.auth.webhookSigningSecret
              ),
              name: 'Connected Chameleon account',
              metadata: { accountId },
              webhookTargetPayload: { accountId },
              targetOwnership: 'multi_user'
            }
          ],
          nextPageToken: null
        };
      },
      webhookRegister: async ctx => {
        const savedTarget = parseWithServiceError(
          targetSchema,
          ctx.input.webhookTargetPayload,
          'Invalid Chameleon webhook target.'
        );
        const signingSecret = parseWithServiceError(
          registrationSchema.shape.signingSecret,
          ctx.auth.webhookSigningSecret,
          'Add the Chameleon webhook signing secret to this connection.'
        );
        const url = parseWithServiceError(
          z.url({ protocol: /^https$/ }),
          ctx.input.webhookUrl,
          'Chameleon requires an HTTPS webhook URL.'
        );
        const client = new ChameleonClient(ctx.auth.token);
        if (savedTarget.accountId !== (await getAccountId(client)))
          throw createApiServiceError(
            'The Chameleon account changed after webhook discovery.'
          );
        if (
          targetIdentity(savedTarget.accountId, signingSecret) !==
          ctx.input.webhookTargetIdentifier
        )
          throw createApiServiceError(
            'The Chameleon webhook signing secret changed after discovery.'
          );
        const result = await client.createWebhook({ url, topics: [topic], kind: 'webhook' });
        // The public API guarantees the hook ID and destination, but does not
        // promise to echo topics or subscription type in the create response.
        const created = hookSchema
          .extend({
            uid: z.literal(url),
            kind: z.literal('webhook').optional(),
            topics: z.tuple([z.literal(topic)]).optional()
          })
          .safeParse(result);
        if (!created.success) {
          const identifiable = hookSchema.safeParse(result);
          if (identifiable.success) await removeHook(client, identifiable.data.id);
          throw createApiServiceError(
            'Chameleon returned a webhook that did not match the requested configuration.'
          );
        }
        return {
          webhookRegistrationIdentifier: created.data.id,
          webhookRegistrationPayload: {
            ...savedTarget,
            hookId: created.data.id,
            signingSecret
          }
        };
      },
      webhookUnregister: async ctx => {
        const saved = parseWithServiceError(
          registrationSchema,
          ctx.input.webhookRegistrationPayload,
          'Invalid saved Chameleon webhook registration.'
        );
        const client = new ChameleonClient(ctx.auth.token);
        if (saved.accountId !== (await getAccountId(client)))
          throw createApiServiceError(
            'The saved Chameleon webhook belongs to a different account.'
          );
        try {
          await removeHook(client, saved.hookId);
        } catch (error) {
          if (getUpstreamErrorStatus(error) !== 404) throw error;
          const list = parseWithServiceError(
            z.object({ webhooks: z.array(hookSchema) }),
            await client.listWebhooks(),
            'Chameleon returned an invalid webhook list.'
          );
          if (list.webhooks.some(hook => hook.id === saved.hookId)) throw error;
        }
      }
    },
    process: async ctx => {
      const reject = (reason: string, status: number, headers?: Record<string, string>) => {
        ctx.warn({ message: 'Chameleon webhook delivery ignored', reason });
        return skipWebhook(`chameleon_webhook_${reason}`, { status, headers, body: '' });
      };
      const saved = registrationSchema.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success) return reject('registration_invalid', 500);
      const { request } = ctx.input;
      if (request.method !== 'POST')
        return reject('method_not_allowed', 405, { Allow: 'POST' });
      const signature = request.headers.get('x-chameleon-signature');
      if (!signature) return reject('signature_missing', 400);
      if (!/^[a-f0-9]{64}$/.test(signature)) return reject('signature_invalid', 400);
      const raw = Buffer.from(await request.arrayBuffer());
      if (
        !verifyHmacSignature({
          secret: saved.data.signingSecret,
          signature,
          payload: raw,
          digest: 'hex'
        })
      )
        return reject('signature_invalid', 400);
      if (request.headers.get('x-chameleon-id') !== saved.data.hookId)
        return reject('hook_mismatch', 403);
      let body: unknown;
      try {
        body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        return reject('json_invalid', 400);
      }
      const envelope = eventSchema.safeParse(body);
      if (!envelope.success) return reject('envelope_invalid', 400);
      const sentAt = Date.parse(envelope.data.sent_at);
      if (!Number.isFinite(sentAt) || Math.abs(Date.now() - sentAt) > 300_000)
        return reject('request_stale', 400);
      if (envelope.data.kind === 'ping') {
        const ping = accountSchema.safeParse(envelope.data.data);
        if (!ping.success) return reject('ping_invalid', 400);
        if (ping.data.account.id !== saved.data.accountId)
          return reject('account_mismatch', 403);
        return { events: [], response: { status: 200, body: '' } };
      }
      if (envelope.data.kind !== topic) return reject('event_unsupported', 200);
      const event = surveyEventSchema.safeParse(envelope.data);
      if (!event.success) return reject('survey_response_invalid', 400);
      // Automatic subscriptions route by target and do not use matchers.
      return {
        events: [{ payload: event.data, matchers: [], idempotencyKey: event.data.id }],
        response: { status: 200, body: '' }
      };
    }
  })
  .routingMatchers(async () => [])
  .build();

export const surveySubmitted = SlateTrigger.create(spec, {
  key: 'survey_submitted',
  name: 'Survey Submitted'
})
  .triggerGroup(surveyEvents)
  .input(surveyEventSchema)
  .output(
    z.object({
      eventId: z.string(),
      responseId: z.string(),
      surveyId: z.string(),
      profileId: z.string().nullable(),
      finishedAt: z.string(),
      payload: surveyEventSchema
    })
  )
  .eventAttributes(['responseId', 'surveyId', 'profileId'])
  .matches(payload => surveyEventSchema.safeParse(payload).success)
  .map(async ctx => ({
    type: topic,
    id: ctx.input.id,
    output: {
      eventId: ctx.input.id,
      responseId: ctx.input.data.response.id,
      surveyId: ctx.input.data.response.survey_id,
      profileId: ctx.input.data.response.profile_id ?? ctx.input.data.profile?.id ?? null,
      finishedAt: ctx.input.data.response.finished_at,
      payload: ctx.input
    }
  }))
  .build();
