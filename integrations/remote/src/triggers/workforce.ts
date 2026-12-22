import {
  createApiServiceError,
  getUpstreamErrorStatus,
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const types = ['employment.onboarding.completed', 'timeoff.requested'] as const;
const uuid = z.uuid();
const target = z.object({ environment: z.enum(['production', 'sandbox']), companyId: uuid });
const registration = target.extend({ hookId: uuid, secret: z.string().min(1) });
const hookIdentity = z.looseObject({ id: uuid });
const hookConfig = hookIdentity.extend({
  url: z.string(),
  subscribed_events: z.array(z.string()),
  subscribe_to_all_events: z.boolean().optional()
});
const destinationConfig = hookConfig.omit({ id: true });
const list = z.object({ data: z.array(hookIdentity) });
const inventorySchema = z.object({
  data: z.array(hookIdentity.extend({ url: z.string().min(1) }))
});
const createEnvelope = z.object({
  data: z.object({ webhook_callback: z.record(z.string(), z.unknown()) })
});
const envelope = z.looseObject({
  company_id: uuid,
  event_type: z.string().min(1),
  event_id: z.string().min(1).optional()
});
const output = z.object({ companyId: uuid, employmentId: uuid, timeOffId: uuid.optional() });
const event = output.extend({ type: z.enum(types), eventId: z.string().min(1) });
const targetId = (value: z.infer<typeof target>) => `${value.environment}:${value.companyId}`;
const company = async (client: Client) => {
  const { identity, mode } = await client.getIdentity();
  return mode === 'partner_client_credentials'
    ? null
    : parseWithServiceError(
        z.object({ id: uuid, name: z.string() }),
        identity.company,
        'Remote did not identify one company.'
      );
};
const callbackList = (client: Client, companyId: string) =>
  client.get(`/companies/${companyId}/webhook-callbacks`);
const inventory = async (client: Client, companyId: string) =>
  parseWithServiceError(
    inventorySchema,
    await callbackList(client, companyId),
    'Remote did not return a valid callback list.'
  ).data;
const matches = (
  entry: Pick<
    z.infer<typeof hookConfig>,
    'url' | 'subscribed_events' | 'subscribe_to_all_events'
  >,
  url: string
) =>
  entry.url === url &&
  entry.subscribe_to_all_events !== true &&
  entry.subscribed_events.length === types.length &&
  types.every(type => entry.subscribed_events.includes(type));
const reconcileError = (url: string, companyId: string, ids: string[] = []) =>
  createApiServiceError(
    `Could not establish ownership of the Remote callback for company ${companyId} at ${url}${ids.length ? ` (callback ${ids.join(', ')})` : ''}. Remote returns its signing key only at creation. List callbacks with GET /v1/companies/${companyId}/webhook-callbacks and compare the exact URL and event set (${types.join(', ')}). Only if you confirm it belongs to this failed setup, use DELETE /v1/webhook-callbacks/{id}, then retry.`,
    { reason: 'remote_webhook_reconcile' }
  );

async function remove(client: Client, companyId: string, hookId: string) {
  try {
    parseWithServiceError(
      z.object({ data: z.object({ status: z.literal('ok') }) }),
      await client.remove(`/webhook-callbacks/${hookId}`),
      'Remote did not confirm callback removal.'
    );
  } catch (error) {
    if (getUpstreamErrorStatus(error) !== 404) throw error;
    const callbacks = parseWithServiceError(
      list,
      await callbackList(client, companyId),
      'Remote did not return a valid callback list.'
    );
    if (callbacks.data.some(item => item.id === hookId)) throw error;
  }
}

export const workforceEvents = triggerGroup(spec, {
  key: 'workforce_events',
  name: 'Workforce Events',
  eventSchema: event
})
  .webhook({
    autoRegistration: {
      async webhookTargetList(ctx) {
        if (ctx.input.pageToken != null)
          throw createApiServiceError('Remote has one webhook target per connection.');
        const client = new Client(ctx.auth);
        const current = await company(client);
        if (!current) return { targets: [], nextPageToken: null };
        try {
          parseWithServiceError(
            list,
            await callbackList(client, current.id),
            'Remote did not return a valid callback list.'
          );
        } catch (error) {
          if ([403, 404].includes(getUpstreamErrorStatus(error) ?? 0))
            return { targets: [], nextPageToken: null };
          throw error;
        }
        const payload = { environment: ctx.auth.environment, companyId: current.id };
        return {
          targets: [
            {
              webhookTargetIdentifier: targetId(payload),
              webhookTargetPayload: payload,
              name: current.name,
              metadata: { companyId: current.id },
              targetOwnership: 'multi_user'
            }
          ],
          nextPageToken: null
        };
      },
      async webhookRegister(ctx) {
        const saved = parseWithServiceError(
          target,
          ctx.input.webhookTargetPayload,
          'Invalid Remote company target.'
        );
        const client = new Client(ctx.auth);
        if (
          saved.environment !== ctx.auth.environment ||
          targetId(saved) !== ctx.input.webhookTargetIdentifier ||
          (await company(client))?.id !== saved.companyId
        )
          throw createApiServiceError(
            'The Remote connection does not match the selected company.'
          );
        const url = z.url({ protocol: /^https$/ }).safeParse(ctx.input.webhookUrl);
        if (!url.success) throw createApiServiceError('Remote needs an HTTPS webhook URL.');
        const prior = await inventory(client, saved.companyId);
        const before = new Set(prior.map(item => item.id));
        const existing = prior.filter(item => item.url === url.data);
        if (existing.length)
          throw reconcileError(
            url.data,
            saved.companyId,
            existing.map(item => item.id)
          );

        let response: unknown;
        try {
          response = await client.post('/webhook-callbacks', {
            url: url.data,
            subscribed_events: [...types]
          });
        } catch (error) {
          const status = getUpstreamErrorStatus(error);
          if (status !== undefined && status < 500 && status !== 408 && status !== 409)
            throw error;
        }
        const callback = createEnvelope.safeParse(response).data?.data.webhook_callback;
        const returnedId = uuid.safeParse(callback?.id).data;
        const secret = z.string().min(1).safeParse(callback?.signing_key).data;
        const callbacks = await inventory(client, saved.companyId).catch(() => {
          throw reconcileError(url.data, saved.companyId);
        });
        const atDestination = callbacks.filter(item => item.url === url.data);
        const ids = atDestination.map(item => item.id);
        const listed = atDestination.length === 1 ? atDestination[0] : undefined;
        if (!listed || before.has(listed.id) || !secret)
          throw reconcileError(url.data, saved.companyId, ids);
        const destination = destinationConfig.safeParse(callback);
        if (
          returnedId
            ? returnedId !== listed.id
            : !destination.success || !matches(destination.data, url.data)
        )
          throw reconcileError(url.data, saved.companyId, ids);
        const readback = hookConfig.safeParse(listed);
        if (!readback.success || !matches(readback.data, url.data)) {
          // Only a successful creation response with this exact record's ID and key
          // authorizes rollback; a URL-only match cannot authorize deletion.
          if (!returnedId) throw reconcileError(url.data, saved.companyId, ids);
          await remove(client, saved.companyId, returnedId);
          throw createApiServiceError(
            'Remote did not save the requested callback configuration.'
          );
        }
        return {
          webhookRegistrationIdentifier: listed.id,
          webhookRegistrationPayload: { ...saved, hookId: listed.id, secret }
        };
      },
      async webhookUnregister(ctx) {
        const saved = parseWithServiceError(
          registration,
          ctx.input.webhookRegistrationPayload,
          'Invalid saved Remote webhook.'
        );
        const client = new Client(ctx.auth);
        if (
          saved.environment !== ctx.auth.environment ||
          (await company(client))?.id !== saved.companyId
        )
          throw createApiServiceError('The Remote connection does not own this callback.');
        await remove(client, saved.companyId, saved.hookId);
      }
    },
    async process(ctx) {
      const reject = (reason: string, status: number) => {
        const code = `remote_webhook_${reason}`;
        if (status === 200) ctx.info({ message: code });
        else ctx.warn({ message: code });
        return skipWebhook(code, {
          status,
          body: '',
          ...(status === 405 && { headers: { Allow: 'POST' } })
        });
      };
      const saved = registration.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success) return reject('registration_invalid', 500);
      const { request } = ctx.input;
      if (request.method !== 'POST') return reject('method_invalid', 405);
      const timestamp = request.headers.get('x-remote-timestamp');
      const signature = request.headers.get('x-remote-signature');
      if (
        !timestamp ||
        !/^\d{13}$/.test(timestamp) ||
        !signature ||
        !/^[a-f0-9]{64}$/.test(signature)
      )
        return reject('signature_invalid', 401);
      if (Math.abs(Date.now() - Number(timestamp)) > 300_000)
        return reject('timestamp_stale', 401);
      const raw = Buffer.from(await request.arrayBuffer());
      if (
        !verifyHmacSignature({
          secret: saved.data.secret,
          signature,
          digest: 'hex',
          payload: Buffer.concat([raw, Buffer.from(`:${timestamp}`)])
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
      if (!parsed.success) return reject('envelope_invalid', 400);
      const fields = parsed.data;
      if (fields.company_id !== saved.data.companyId) return reject('company_mismatch', 403);
      const type = z.enum(types).safeParse(fields.event_type);
      if (!type.success) return reject('event_unsupported', 200);
      const employmentId = uuid.safeParse(fields.employment_id);
      const timeOffId = uuid.safeParse(fields.timeoff_id);
      if (!employmentId.success || (type.data === 'timeoff.requested' && !timeOffId.success))
        return reject('event_invalid', 400);
      // Event-specific examples omit event_id. These are milestones on a single resource.
      const eventId = fields.event_id ?? `${type.data}:${timeOffId.data ?? employmentId.data}`;
      const payload = {
        type: type.data,
        eventId,
        companyId: fields.company_id,
        employmentId: employmentId.data,
        timeOffId: timeOffId.data
      };
      // Target subscriptions route automatic deliveries.
      return {
        events: [{ payload, idempotencyKey: eventId, matchers: [] }],
        response: { status: 200, body: '' }
      };
    }
  })
  .routingMatchers(async () => [])
  .build();

function workforceTrigger(type: (typeof types)[number], key: string, name: string) {
  const input = event.extend({ type: z.literal(type) });
  return SlateTrigger.create(spec, { key, name })
    .triggerGroup(workforceEvents)
    .input(input)
    .output(output)
    .eventAttributes(['companyId', 'employmentId', 'timeOffId'])
    .matches(payload => input.safeParse(payload).success)
    .map(async ({ input: { type, eventId, ...output } }) => ({ type, id: eventId, output }))
    .build();
}

export const onboardingCompleted = workforceTrigger(
  'employment.onboarding.completed',
  'employment_onboarding_completed',
  'Employment Onboarding Completed'
);
export const timeOffRequested = workforceTrigger(
  'timeoff.requested',
  'time_off_requested',
  'Time Off Requested'
);
