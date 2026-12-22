import { randomBytes } from 'node:crypto';
import {
  createApiServiceError,
  getUpstreamErrorStatus,
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  timingSafeStringEqual,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { ConnecteamClient } from '../lib/client';
import { spec } from '../spec';

const eventTypes = [
  'user_created',
  'user_updated',
  'user_archived',
  'user_restored',
  'user_deleted',
  'user_promoted',
  'user_demoted'
] as const;
const id = z.number().int().positive();
const target = z.object({ companyId: z.string().min(1), region: z.enum(['global', 'au']) });
const registration = target.extend({ hookId: id, secret: z.string().regex(/^[0-9a-f]{64}$/) });
const created = z.object({
  id,
  url: z.string(),
  featureType: z.literal('users'),
  isDisabled: z.literal(false),
  entityId: z.null().optional(),
  objectId: z.null().optional(),
  webhookVersion: z.literal(1).optional(),
  eventTypes: z.array(z.string())
});
const listPage = z.object({
  data: z.object({ webhooks: z.array(z.object({ id })).max(100) }),
  paging: z.object({
    offset: z.number().int().nonnegative(),
    total: z.number().int().nonnegative().nullish()
  })
});
const envelope = z.object({
  company: z.string().min(1),
  requestId: z.string().min(1).max(256),
  activityType: z.string(),
  eventType: z.string(),
  eventTimestamp: z.number().int().nonnegative().optional(),
  evnetTimestamp: z.number().int().nonnegative().optional(),
  data: z.unknown()
});
const userFields = z.object({
  firstName: z.string().nullish(),
  lastName: z.string().nullish(),
  userType: z.string().nullish(),
  isArchived: z.boolean().optional()
});
const event = target
  .omit({ region: true })
  .extend({
    requestId: z.string(),
    eventType: z.enum(eventTypes),
    eventTimestamp: z.number().int().nonnegative(),
    userId: id
  })
  .extend(userFields.shape);
const output = event.omit({ requestId: true, eventType: true });
const regionFor = (baseUrl?: string) =>
  baseUrl === 'https://api-au.connecteam.com' ? 'au' : 'global';
const key = (companyId: string, region: z.infer<typeof target>['region']) =>
  `connecteam:users:${region}:${companyId}`;
const eventId = (row: z.infer<typeof event>) =>
  JSON.stringify([row.companyId, row.requestId, row.eventType, row.userId]);
const skip = (reason: string, status: number, headers?: Record<string, string>) =>
  skipWebhook(`connecteam_webhook_${reason}`, { status, headers });

export let userEvents = triggerGroup(spec, {
  key: 'users',
  name: 'User Events',
  eventSchema: event
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        if (ctx.input.pageToken != null)
          throw createApiServiceError('Invalid Connecteam discovery token.');
        const client = new ConnecteamClient(ctx.auth);
        let account: Awaited<ReturnType<ConnecteamClient['getAccount']>>;
        try {
          account = await client.getAccount();
          await client.getWebhooks({ featureType: 'users', limit: 1 });
        } catch (error) {
          const status = getUpstreamErrorStatus(error);
          if (status === 403 || status === 404) return { targets: [], nextPageToken: null };
          throw error;
        }
        const region = regionFor(ctx.auth.baseUrl);
        return {
          targets: [
            {
              webhookTargetIdentifier: key(account.companyId, region),
              webhookTargetPayload: { companyId: account.companyId, region },
              metadata: { companyId: account.companyId, region },
              name: account.companyName,
              targetOwnership: 'multi_user'
            }
          ],
          nextPageToken: null
        };
      },
      webhookRegister: async ctx => {
        const { companyId, region } = parseWithServiceError(
          target,
          ctx.input.webhookTargetPayload,
          'Invalid Connecteam target.'
        );
        const client = new ConnecteamClient(ctx.auth);
        const account = await client.getAccount();
        if (
          companyId !== account.companyId ||
          region !== regionFor(ctx.auth.baseUrl) ||
          key(companyId, region) !== ctx.input.webhookTargetIdentifier
        ) {
          throw createApiServiceError('The Connecteam company has changed.');
        }
        const webhookUrl = parseWithServiceError(
          z
            .string()
            .url()
            .refine(value => value.startsWith('https://')),
          ctx.input.webhookUrl,
          'Connecteam requires an HTTPS callback URL.'
        );
        const secret = randomBytes(32).toString('hex');
        let response: Awaited<ReturnType<ConnecteamClient['createWebhook']>>;
        try {
          response = await client.createWebhook({
            name: 'User Events',
            featureType: 'users',
            url: webhookUrl,
            isDisabled: false,
            eventTypes: [...eventTypes],
            secretKey: secret
          });
        } catch (error) {
          throw createApiServiceError(
            'Connecteam could not create the user webhook. Check Settings access.',
            {
              upstreamStatus: getUpstreamErrorStatus(error)
            }
          );
        }
        // The API reference wraps data; the guide also shows a flattened response.
        const raw = response?.data ?? response;
        const hookId = parseWithServiceError(
          id,
          raw?.id,
          'Connecteam did not return a webhook ID.'
        );
        const hook = created.safeParse(raw);
        if (
          !hook.success ||
          hook.data.url !== webhookUrl ||
          hook.data.eventTypes.length !== eventTypes.length ||
          !eventTypes.every(type => hook.data.eventTypes.includes(type))
        ) {
          await client.deleteWebhook(hookId);
          throw createApiServiceError(
            'The Connecteam webhook did not match the requested configuration.'
          );
        }
        return {
          webhookRegistrationIdentifier: String(hookId),
          webhookRegistrationPayload: { companyId, region, hookId, secret }
        };
      },
      webhookUnregister: async ctx => {
        const saved = parseWithServiceError(
          registration,
          ctx.input.webhookRegistrationPayload,
          'Invalid Connecteam registration.'
        );
        const client = new ConnecteamClient(ctx.auth);
        if (
          regionFor(ctx.auth.baseUrl) !== saved.region ||
          (await client.getAccount()).companyId !== saved.companyId
        ) {
          throw createApiServiceError('The Connecteam company has changed.');
        }
        try {
          await client.deleteWebhook(saved.hookId);
        } catch (error) {
          if (getUpstreamErrorStatus(error) !== 404) throw error;
          let offset = 0;
          for (let attempt = 0; attempt < 10; attempt++) {
            const page = parseWithServiceError(
              listPage,
              await client.getWebhooks({ featureType: 'users', limit: 100, offset }),
              'Connecteam returned an invalid webhook list.'
            );
            const rows = page.data.webhooks;
            if (rows.some(row => row.id === saved.hookId)) throw error;
            const next = page.paging.offset;
            if (page.paging.total != null && page.paging.total <= offset + rows.length) return;
            if (next <= offset) {
              if (page.paging.total == null && rows.length < 100) return;
              throw error;
            }
            offset = next;
          }
          throw error;
        }
      }
    },
    process: async ctx => {
      const saved = registration.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success) return skip('registration_invalid', 500);
      const request = ctx.input.request;
      if (request.method !== 'POST') return skip('method_invalid', 405, { Allow: 'POST' });
      if (!timingSafeStringEqual(saved.data.secret, request.headers.get('x-webhook-secret'))) {
        return skip('secret_invalid', 401);
      }
      let raw: unknown;
      try {
        raw = JSON.parse(
          new TextDecoder('utf-8', { fatal: true }).decode(await request.arrayBuffer())
        );
      } catch {
        return skip('json_invalid', 400);
      }
      const payload = envelope.safeParse(raw);
      if (!payload.success) return skip('envelope_invalid', 400);
      if (payload.data.company !== saved.data.companyId) return skip('company_mismatch', 403);
      const type = z.enum(eventTypes).safeParse(payload.data.eventType);
      if (!type.success) return skip('unsupported_event', 200);
      const eventTimestamp = payload.data.eventTimestamp ?? payload.data.evnetTimestamp;
      const full = type.data === 'user_created' || type.data === 'user_updated';
      const rows = z
        .array(
          full
            ? userFields.extend({ userId: id })
            : z.object({ id }).transform(row => ({ userId: row.id }))
        )
        .max(500)
        .safeParse(payload.data.data);
      if (
        payload.data.activityType !== 'User' ||
        !rows.success ||
        eventTimestamp === undefined
      ) {
        return skip('payload_invalid', 400);
      }
      const items = rows.data.map(row => ({
        ...row,
        companyId: saved.data.companyId,
        eventType: type.data,
        requestId: payload.data.requestId,
        eventTimestamp
      }));
      return {
        events: [...new Map(items.map(item => [eventId(item), item])).entries()].map(
          ([idempotencyKey, payload]) => ({ idempotencyKey, payload, matchers: [] })
        ),
        response: { status: 200 }
      };
    }
  })
  // Automatic registration routes through the saved company subscription.
  .routingMatchers(async () => [])
  .build();

export let userTriggers = eventTypes.map(type =>
  SlateTrigger.create(spec, {
    key: type,
    name: `User ${type.slice(5, 6).toUpperCase()}${type.slice(6)}`
  })
    .triggerGroup(userEvents)
    .input(event)
    .output(output)
    .eventAttributes(['companyId', 'userId'])
    .matches(payload => {
      const parsed = event.safeParse(payload);
      return parsed.success && parsed.data.eventType === type;
    })
    .map(async ({ input }) => ({
      type: input.eventType.replace('_', '.'),
      id: eventId(input),
      output: output.parse(input)
    }))
    .build()
);
