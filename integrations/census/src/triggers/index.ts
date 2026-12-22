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
import { Client, endpoint, regionFor } from '../lib/client';
import { spec } from '../spec';

const events = [
  'sync.triggered',
  'sync.started',
  'sync.completed',
  'sync.success',
  'sync.failed',
  'sync.alert.raised',
  'sync.alert.resolved'
] as const;
const eventName = z.enum(events);
const id = z.number().int().positive();
const groupId = z.string().min(1).max(256);
const region = z.enum(['us', 'eu']);
const target = z.object({ groupId, sourceId: id, region });
const registration = target.extend({
  hookId: id,
  endpoint: z.url(),
  secret: z.string().min(1)
});
const page = z
  .string()
  .regex(/^(?:[1-9]|10)$/)
  .transform(Number);
const created = z.object({
  id,
  group_id: groupId,
  endpoint: z.url(),
  events: z.array(eventName),
  secret: registration.shape.secret
});
const common = z.object({ group_id: groupId, sync_id: id, sync_run_id: id });
const alertFields = z.object({
  alert_instance_id: id,
  alert_type: z.string().min(1),
  message: z.string(),
  details: z.string(),
  followup_url: z.url()
});
// https://fivetran.com/docs/activations/syncs/sync-monitoring/sync-lifecycle-webhooks
const providerEvent = common.extend({
  event: eventName,
  status: z.enum(['ok', 'emergency']).optional(),
  ...alertFields.partial().shape
});
const eventSchema = providerEvent.extend({ registrationRegion: region });
const triggerInput = (name: (typeof events)[number]) =>
  eventSchema.extend({ event: z.literal(name) }).superRefine((payload, ctx) => {
    if (name === 'sync.completed' && payload.status === undefined)
      ctx.addIssue({
        code: 'custom',
        path: ['status'],
        message: 'A completed run has a status.'
      });
    if (
      (name === 'sync.alert.raised' || name === 'sync.alert.resolved') &&
      !alertFields.safeParse(payload).success
    )
      ctx.addIssue({ code: 'custom', message: 'A sync alert includes its alert details.' });
  });
const eventId = (event: z.infer<typeof eventSchema>) =>
  JSON.stringify([
    event.group_id,
    event.sync_id,
    event.sync_run_id,
    event.event,
    event.alert_instance_id ?? null
  ]);
const identifier = ({ region, groupId }: z.infer<typeof target>) =>
  JSON.stringify([region, groupId]);
const clientFor = (auth: { token: string }, selectedRegion: z.infer<typeof region>) =>
  new Client({ token: auth.token, region: selectedRegion, apiVersion: 'v2' });
const requirePersonal = (credentialType: string | undefined) => {
  if (credentialType !== 'personal')
    throw createApiServiceError('Sync events require an Activations personal access token.');
};

export const syncEvents = triggerGroup(spec, {
  key: 'sync_events',
  name: 'Sync Events',
  description: 'Receive Activations sync run lifecycle and alert events.',
  eventSchema
})
  // Automatic webhook routing uses the subscribed group target.
  .routingMatchers(async () => [])
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        const { auth, config, input } = ctx;
        const pageNumber =
          input.pageToken == null
            ? 1
            : parseWithServiceError(
                page,
                input.pageToken,
                'Invalid Activations source page token.'
              );
        if (auth.credentialType !== 'personal') return { targets: [], nextPageToken: null };
        const region = regionFor(auth, config);
        const client = clientFor(auth, region);
        const { items, pagination } = await client.listActivationSources(pageNumber);
        if (
          !pagination ||
          pagination.page !== pageNumber ||
          pagination.nextPage === undefined ||
          (pagination.nextPage !== null && pagination.nextPage !== pageNumber + 1)
        )
          throw createApiServiceError('Activations returned an invalid source page.');
        const targets = new Map(
          items.map(source => {
            const webhookTargetPayload = {
              groupId: source.group_id,
              sourceId: source.id,
              region
            };
            const webhookTargetIdentifier = identifier(webhookTargetPayload);
            return [
              webhookTargetIdentifier,
              {
                webhookTargetIdentifier,
                webhookTargetPayload,
                name: source.group_id,
                metadata: { groupId: source.group_id },
                targetOwnership: 'multi_user' as const
              }
            ] as const;
          })
        );
        const isPartial = pageNumber === 10 && pagination.nextPage !== null;
        if (isPartial) ctx.warn({ message: 'census_webhook_source_page_limit' });
        return {
          targets: [...targets.values()],
          isPartial,
          nextPageToken:
            pagination.nextPage !== null && !isPartial ? String(pagination.nextPage) : null
        };
      },
      webhookRegister: async ctx => {
        const { auth, config, input } = ctx;
        requirePersonal(auth.credentialType);
        const saved = parseWithServiceError(
          target,
          input.webhookTargetPayload,
          'Invalid Activations target.'
        );
        if (
          regionFor(auth, config) !== saved.region ||
          identifier(saved) !== input.webhookTargetIdentifier
        )
          throw createApiServiceError('The Activations webhook target changed.');
        const url = endpoint(input.webhookUrl);
        const client = clientFor(auth, saved.region);
        const source = await client.getActivationSource(saved.sourceId);
        if (source.group_id !== saved.groupId)
          throw createApiServiceError('The Activations source moved to another group.');
        const raw = await client.createActivationWebhook(saved.groupId, url, [...events]);
        const result = created.safeParse(raw);
        if (
          !result.success ||
          result.data.group_id !== saved.groupId ||
          result.data.endpoint !== url ||
          new Set(result.data.events).size !== events.length ||
          result.data.events.length !== events.length
        ) {
          const known = z.object({ id }).safeParse(raw);
          if (known.success) {
            try {
              await client.deleteActivationWebhook(known.data.id);
            } catch (error) {
              ctx.warn({ message: 'census_webhook_registration_cleanup_failed' });
              throw error;
            }
          }
          throw createApiServiceError(
            'Activations did not confirm the requested webhook configuration.'
          );
        }
        return {
          webhookRegistrationIdentifier: String(result.data.id),
          webhookRegistrationPayload: {
            ...saved,
            hookId: result.data.id,
            endpoint: url,
            secret: result.data.secret
          }
        };
      },
      webhookUnregister: async ({ auth, config, input }) => {
        requirePersonal(auth.credentialType);
        const saved = parseWithServiceError(
          registration,
          input.webhookRegistrationPayload,
          'Invalid saved Activations webhook.'
        );
        if (regionFor(auth, config) !== saved.region)
          throw createApiServiceError(
            'The Activations webhook belongs to a different region.'
          );
        const client = clientFor(auth, saved.region);
        const findHook = async () =>
          (await client.listActivationWebhooks()).find(hook => hook.id === saved.hookId);
        const confirmGroup = async () => {
          const source = await client.getActivationSource(saved.sourceId);
          if (source.group_id !== saved.groupId)
            throw createApiServiceError(
              'Cannot confirm webhook removal in the original group.'
            );
        };
        const hook = await findHook();
        if (!hook) {
          await confirmGroup();
          return;
        }
        if (hook.group_id !== saved.groupId || hook.endpoint !== saved.endpoint)
          throw createApiServiceError(
            'The Activations webhook no longer matches the saved registration.'
          );
        try {
          await client.deleteActivationWebhook(saved.hookId);
        } catch (error) {
          if (getUpstreamErrorStatus(error) !== 404 || (await findHook())) throw error;
          await confirmGroup();
        }
      }
    },
    process: async ctx => {
      const { request, webhookRegistrationPayload } = ctx.input;
      const reject = (reason: string, status: number, headers?: Record<string, string>) => {
        const code = `census_webhook_${reason}`;
        ctx.warn({ message: code });
        return skipWebhook(code, { status, headers, body: '' });
      };
      const saved = registration.safeParse(webhookRegistrationPayload);
      if (!saved.success) return reject('registration_invalid', 500);
      if (request.method !== 'POST') return reject('method_invalid', 405, { Allow: 'POST' });
      const signature = request.headers.get('x-signature');
      if (!signature || !/^[A-Za-z0-9+/]{43}=$/.test(signature))
        return reject('signature_invalid', 401);
      let raw: Uint8Array;
      try {
        raw = new Uint8Array(await request.arrayBuffer());
      } catch {
        return reject('body_invalid', 400);
      }
      // The provider signs the byte body only; there is no signed timestamp.
      if (
        !verifyHmacSignature({
          secret: saved.data.secret,
          payload: raw,
          signature,
          digest: 'base64'
        })
      )
        return reject('signature_invalid', 401);
      let body: unknown;
      try {
        body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        return reject('body_invalid', 400);
      }
      const envelope = common.extend({ event: z.string() }).safeParse(body);
      if (!envelope.success) return reject('payload_invalid', 400);
      if (envelope.data.group_id !== saved.data.groupId) return reject('group_mismatch', 403);
      const name = eventName.safeParse(envelope.data.event);
      if (!name.success) return reject('event_unsupported', 200);
      const event = providerEvent.safeParse(body);
      if (!event.success) return reject('payload_invalid', 400);
      const parsed = triggerInput(name.data).safeParse({
        ...event.data,
        registrationRegion: saved.data.region
      });
      if (!parsed.success) return reject('payload_invalid', 400);
      return {
        events: [{ payload: parsed.data, idempotencyKey: eventId(parsed.data), matchers: [] }],
        response: { status: 200, body: '' }
      };
    }
  })
  .build();

const output = z.object({
  groupId,
  syncId: id,
  syncRunId: id,
  status: eventSchema.shape.status,
  alertInstanceId: eventSchema.shape.alert_instance_id,
  alertType: eventSchema.shape.alert_type,
  message: eventSchema.shape.message,
  details: eventSchema.shape.details,
  followupUrl: eventSchema.shape.followup_url
});
export const syncTriggers = events.map(name => {
  const input = triggerInput(name);
  return SlateTrigger.create(spec, {
    key: name.replaceAll('.', '_'),
    name: name
      .split('.')
      .map(part => part[0]!.toUpperCase() + part.slice(1))
      .join(' '),
    description: `Receive the Activations ${name} event.`
  })
    .triggerGroup(syncEvents)
    .input(input)
    .output(output)
    .eventAttributes(['groupId', 'syncId', 'syncRunId', 'status', 'alertType'])
    .matches(payload => input.safeParse(payload).success)
    .map(async ({ auth, config, input }) => {
      requirePersonal(auth.credentialType);
      if (regionFor(auth, config) !== input.registrationRegion)
        throw createApiServiceError(
          'The Activations sync event belongs to a different region.'
        );
      // Group subscriptions do not grant the receiving connection access to every sync.
      // https://fivetran.com/docs/activations/census-migration-faq#access-controls-and-permissions
      await clientFor(auth, input.registrationRegion).assertActivationSyncAccess(
        input.sync_id
      );
      return {
        type: input.event,
        id: eventId(input),
        output: {
          groupId: input.group_id,
          syncId: input.sync_id,
          syncRunId: input.sync_run_id,
          status: input.status,
          alertInstanceId: input.alert_instance_id,
          alertType: input.alert_type,
          message: input.message,
          details: input.details,
          followupUrl: input.followup_url
        }
      };
    })
    .build();
});
