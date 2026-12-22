import { randomBytes } from 'node:crypto';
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
import type { Client } from '../lib/client';
import { createClient } from '../lib/helpers';
import { spec } from '../spec';

const uuid = z.uuid();
const emptyId = '00000000-0000-0000-0000-000000000000';
const action = 'Build|BuildStart';
const webhookModule = 'Build';
const pageSize = 100;
const pageLimit = 10;
const stamp = z.iso.datetime({ offset: true });
const profile = z
  .object({
    id: uuid.optional(),
    profileId: uuid.optional(),
    organizationId: uuid,
    name: z.string().nullish()
  })
  .refine(
    value =>
      Boolean(value.id ?? value.profileId) &&
      (!value.id || !value.profileId || value.id === value.profileId)
  );
const target = z.object({
  instance: z.string().min(1),
  organizationId: uuid,
  profileId: uuid
});
const registration = target.extend({
  hookId: uuid,
  secret: z.string().regex(/^[a-f0-9]{64}$/),
  webhookUrl: z.url()
});
const hookIdentity = z.object({ id: uuid, name: z.string().nullish(), postUrl: z.string() });
const hook = hookIdentity.extend({
  organizationId: uuid,
  profileId: uuid,
  module: z.literal(webhookModule),
  enabled: z.literal(true),
  actions: z.array(z.string())
});
const envelope = z.object({
  deliveryId: uuid,
  timestamp: stamp,
  action: z.string().min(1),
  title: z.string(),
  message: z.string(),
  item: z.object({ organizationId: uuid, profileId: uuid }).passthrough(),
  links: z
    .object({ detail: z.string().optional(), viewlogs: z.string().optional() })
    .optional()
});
const startedItem = z.object({
  id: uuid,
  organizationId: uuid,
  profileId: uuid,
  taskId: uuid.optional(),
  buildId: uuid.optional(),
  branchId: uuid.optional(),
  commitId: uuid.optional(),
  queueItemStatus: z.number().int().optional()
});
const event = z.object({
  deliveryId: uuid,
  timestamp: stamp,
  action: z.literal(action),
  organizationId: uuid,
  profileId: uuid,
  taskId: uuid,
  buildId: uuid.optional(),
  branchId: uuid.optional(),
  commitId: uuid.optional(),
  queueItemStatus: z.number().int().optional(),
  title: z.string(),
  message: z.string(),
  links: envelope.shape.links
});

const instanceFor = (value: string) => value.replace(/\/+$/, '');
const identifier = (value: z.infer<typeof target>) =>
  JSON.stringify([value.instance, value.organizationId, value.profileId]);
const statusIs = (error: unknown, status: number) => getUpstreamErrorStatus(error) === status;
const listHooks = async (client: Client, page: number) =>
  parseWithServiceError(
    z.array(hookIdentity),
    await client.listWebhooks({ page, size: pageSize }),
    'Appcircle returned an invalid webhook list.'
  );
const findHook = async (
  client: Client,
  matches: (item: z.infer<typeof hookIdentity>) => boolean
) => {
  for (let page = 0; page < pageLimit; page++) {
    const items = await listHooks(client, page);
    const found = items.find(matches);
    if (found) return found;
    if (items.length < pageSize) return undefined;
  }
  throw createApiServiceError(
    'Could not confirm the Appcircle webhook within the discovery limit.'
  );
};

const verifyProfile = async (client: Client, value: z.infer<typeof target>) => {
  const current = parseWithServiceError(
    profile,
    await client.getBuildProfile(value.profileId),
    'Appcircle did not return the watched build profile.'
  );
  if (
    (current.profileId ?? current.id) !== value.profileId ||
    current.organizationId !== value.organizationId
  )
    throw createApiServiceError(
      'The Appcircle build profile no longer belongs to the saved target.'
    );
};

export const buildEvents = triggerGroup(spec, {
  key: 'build_events',
  name: 'Build Events',
  eventSchema: event
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        const page =
          ctx.input.pageToken === null
            ? 0
            : parseWithServiceError(
                z
                  .number()
                  .int()
                  .min(1)
                  .max(pageLimit - 1),
                ctx.input.pageToken,
                'Invalid Appcircle profile page.'
              );
        const client = createClient({ auth: ctx.auth, config: ctx.config });
        let rows: z.infer<typeof profile>[];
        try {
          if (page === 0) await listHooks(client, 0);
          rows = parseWithServiceError(
            z.array(profile),
            await client.listBuildProfiles({ page, size: pageSize }),
            'Appcircle returned an invalid build profile list.'
          );
        } catch (error) {
          if (statusIs(error, 403) || statusIs(error, 404))
            return { targets: [], nextPageToken: null, isPartial: true };
          throw error;
        }
        const targets = new Map<
          string,
          {
            name: string;
            metadata: z.infer<typeof target>;
            webhookTargetIdentifier: string;
            webhookTargetPayload: z.infer<typeof target>;
            targetOwnership: 'multi_user';
          }
        >();
        for (const value of rows) {
          const parsed = parseWithServiceError(
            target,
            {
              instance: instanceFor(ctx.config.apiBaseUrl),
              organizationId: value.organizationId,
              profileId: value.profileId ?? value.id
            },
            'Appcircle returned an invalid discovery target.'
          );
          const webhookTargetIdentifier = identifier(parsed);
          targets.set(webhookTargetIdentifier, {
            name: value.name || parsed.profileId,
            metadata: parsed,
            webhookTargetIdentifier,
            webhookTargetPayload: parsed,
            targetOwnership: 'multi_user'
          });
        }
        const atLimit = rows.length >= pageSize && page === pageLimit - 1;
        if (atLimit)
          ctx.warn({
            reason: 'appcircle_profile_discovery_limit',
            message: 'Only the first ten build profile pages were checked.'
          });
        return {
          targets: [...targets.values()],
          nextPageToken: rows.length < pageSize || atLimit ? null : page + 1,
          ...(atLimit && { isPartial: true })
        };
      },
      webhookRegister: async ctx => {
        const value = parseWithServiceError(
          target,
          ctx.input.webhookTargetPayload,
          'Invalid Appcircle webhook target.'
        );
        if (
          value.instance !== instanceFor(ctx.config.apiBaseUrl) ||
          identifier(value) !== ctx.input.webhookTargetIdentifier
        )
          throw createApiServiceError(
            'The Appcircle webhook target does not match this connection.'
          );
        const webhookUrl = parseWithServiceError(
          z.url().refine(url => {
            try {
              const parsed = new URL(url);
              return (
                parsed.protocol === 'https:' &&
                !parsed.username &&
                !parsed.password &&
                !parsed.hash
              );
            } catch {
              return false;
            }
          }),
          ctx.input.webhookUrl,
          'An HTTPS webhook URL is required.'
        );
        const client = createClient({ auth: ctx.auth, config: ctx.config });
        await verifyProfile(client, value);
        const secret = randomBytes(32).toString('hex');
        const name = `Build events ${randomBytes(12).toString('hex')}`;
        const created = await client.createWebhook({
          name,
          postUrl: webhookUrl,
          actions: [action],
          enabled: true,
          module: webhookModule,
          profileId: value.profileId,
          secretKey: secret,
          organizationId: value.organizationId
        });
        const receipt = z
          .union([uuid, z.object({ id: uuid }).transform(body => body.id)])
          .safeParse(created);
        const hookId = receipt.success
          ? receipt.data
          : (await findHook(client, item => item.name === name && item.postUrl === webhookUrl))
              ?.id;
        if (!hookId)
          throw createApiServiceError('Appcircle did not identify the created webhook.');
        try {
          const read = parseWithServiceError(
            hook,
            await client.getWebhook(hookId),
            'Appcircle returned invalid webhook settings.'
          );
          if (
            read.id !== hookId ||
            read.postUrl !== webhookUrl ||
            read.profileId !== value.profileId ||
            read.organizationId !== value.organizationId ||
            read.actions.length !== 1 ||
            read.actions[0] !== action
          )
            throw createApiServiceError(
              'Appcircle did not save the requested webhook settings.'
            );
        } catch (error) {
          await client.deleteWebhook(hookId);
          throw error;
        }
        return {
          webhookRegistrationIdentifier: hookId,
          webhookRegistrationPayload: { ...value, hookId, secret, webhookUrl }
        };
      },
      webhookUnregister: async ctx => {
        const saved = parseWithServiceError(
          registration,
          ctx.input.webhookRegistrationPayload,
          'Invalid Appcircle webhook registration.'
        );
        if (saved.instance !== instanceFor(ctx.config.apiBaseUrl))
          throw createApiServiceError('The Appcircle webhook belongs to another instance.');
        const client = createClient({ auth: ctx.auth, config: ctx.config });
        // The build profile may be gone. Verify the organization on the authenticated
        // hook record instead. Appcircle's list API cannot prove absence for a specific
        // organization, so propagate a 404 from either read or delete.
        const identity = parseWithServiceError(
          hookIdentity.extend({ organizationId: uuid, profileId: uuid }),
          await client.getWebhook(saved.hookId),
          'Appcircle returned invalid saved webhook settings.'
        );
        if (
          identity.id !== saved.hookId ||
          identity.organizationId !== saved.organizationId ||
          identity.profileId !== saved.profileId ||
          identity.postUrl !== saved.webhookUrl
        )
          throw createApiServiceError(
            'Appcircle returned a webhook that does not match this registration.'
          );
        await client.deleteWebhook(saved.hookId);
      }
    },
    process: async ctx => {
      const { request, webhookRegistrationPayload } = ctx.input;
      const skip = (code: string, status: number, body: string) => {
        const reason = `appcircle_webhook_${code}`;
        if (status >= 400) ctx.warn({ reason, message: body });
        else ctx.info({ reason, message: body });
        return skipWebhook(reason, {
          status,
          body,
          ...(status === 405 && { headers: { Allow: 'POST' } })
        });
      };
      const saved = registration.safeParse(webhookRegistrationPayload);
      if (!saved.success) return skip('registration_invalid', 500, 'Invalid registration.');
      if (request.method !== 'POST') return skip('method_invalid', 405, 'POST required.');
      const signature = request.headers.get('ac_signature');
      if (!signature || !/^[a-f0-9]{64}$/i.test(signature))
        return skip('signature_invalid', 401, 'Invalid Appcircle signature.');
      let raw: Uint8Array;
      try {
        raw = new Uint8Array(await request.arrayBuffer());
      } catch {
        return skip('body_invalid', 400, 'Could not read the body.');
      }
      if (
        !verifyHmacSignature({
          secret: saved.data.secret,
          payload: raw,
          signature: signature.toLowerCase(),
          digest: 'hex'
        })
      )
        return skip('signature_invalid', 401, 'Invalid Appcircle signature.');
      let body: unknown;
      try {
        body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        return skip('body_invalid', 400, 'Invalid JSON body.');
      }
      const parsed = envelope.safeParse(body);
      if (!parsed.success)
        return skip('payload_invalid', 400, 'Invalid Appcircle notification.');
      const data = parsed.data;
      if (Math.abs(Date.now() - Date.parse(data.timestamp)) > 10 * 60_000)
        return skip(
          'timestamp_stale',
          401,
          'The signed timestamp is outside the delivery window.'
        );
      if (
        data.item.organizationId !== saved.data.organizationId ||
        data.item.profileId !== saved.data.profileId
      )
        return skip('target_mismatch', 403, 'Wrong Appcircle organization or profile.');
      if (data.action !== action)
        return skip('event_unsupported', 200, 'Unsupported notification.');
      const item = startedItem.safeParse(data.item);
      if (!item.success) return skip('payload_invalid', 400, 'Invalid Appcircle build.');
      const { organizationId, profileId, buildId, branchId, commitId, queueItemStatus } =
        item.data;
      const payload = {
        deliveryId: data.deliveryId,
        timestamp: data.timestamp,
        action,
        organizationId,
        profileId,
        taskId: item.data.taskId ?? item.data.id,
        buildId: buildId === emptyId ? undefined : buildId,
        branchId,
        commitId,
        queueItemStatus,
        title: data.title,
        message: data.message,
        links: data.links
      };
      // Automatic webhook target subscriptions handle routing.
      return {
        events: [{ payload, idempotencyKey: data.deliveryId, matchers: [] }],
        response: { status: 200, body: '' }
      };
    }
  })
  .routingMatchers(async () => [])
  .build();

export const buildStarted = SlateTrigger.create(spec, {
  key: 'build_started',
  name: 'Build Started'
})
  .triggerGroup(buildEvents)
  .input(event)
  .output(event)
  .eventAttributes(['organizationId', 'profileId', 'taskId', 'buildId', 'branchId'])
  .matches(payload => event.safeParse(payload).success)
  .map(async ctx => ({ type: 'build.started', id: ctx.input.deliveryId, output: ctx.input }))
  .build();
