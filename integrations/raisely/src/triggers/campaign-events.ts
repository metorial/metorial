import { randomBytes } from 'node:crypto';
import {
  createApiServiceError,
  getUpstreamErrorStatus,
  parseWithServiceError,
  SlateTrigger,
  type SlateWebhookTarget,
  skipWebhook,
  timingSafeStringEqual,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { RaiselyClient } from '../lib/client';
import { spec } from '../spec';

const families = {
  donation_event: [
    'donation.created',
    'donation.succeeded',
    'donation.updated',
    'donation.refunded',
    'donation.deleted',
    'donation.achDisputed',
    'donation.achVerificationEmailSent'
  ],
  subscription_event: [
    'subscription.created',
    'subscription.succeeded',
    'subscription.updated',
    'subscription.failing',
    'subscription.failed',
    'subscription.rebilled',
    'subscription.paused',
    'subscription.resumed',
    'subscription.cancelled',
    'subscription.deleted',
    'subscription.achDisputed',
    'subscription.achVerificationEmailSent'
  ],
  profile_event: [
    'profile.created',
    'profile.updated',
    'profile.deleted',
    'profile.totalUpdated',
    'profile.exerciseTotalUpdated',
    'profile.memberAdded',
    'profile.memberRemoved',
    'badge.awarded',
    'badge.revoked'
  ],
  supporter_event: ['user.created', 'user.updated'],
  order_event: ['order.created', 'order.succeeded'],
  post_event: ['post.created', 'post.updated', 'post.deleted']
} satisfies Record<string, string[]>;
const subscriptions = new Set(Object.values(families).flat());
const resourceId = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const campaignTarget = z.object({ campaignUuid: resourceId });
const httpsUrl = z.url({ protocol: /^https$/ }).refine(url => {
  if (!URL.canParse(url)) return false;
  const parsed = new URL(url);
  return !parsed.username && !parsed.password && !parsed.hash;
});
const registration = campaignTarget.extend({
  webhookUuid: resourceId,
  secret: z.string().regex(/^[a-f0-9]{64}$/),
  url: httpsUrl
});
const webhook = campaignTarget.extend({
  uuid: resourceId,
  url: httpsUrl,
  secret: z.string(),
  events: z.array(z.string())
});
const paging = z.object({
  nextUrl: z.union([z.string().min(1), z.boolean()]).optional(),
  total: z.number().int().nonnegative().optional(),
  limit: z.number().int().positive().optional(),
  offset: z.number().int().nonnegative().optional()
});
const hookIdentity = z.object({ uuid: resourceId });
const hookPage = z.object({ data: z.array(hookIdentity), pagination: paging.optional() });
const recoveryPage = hookPage.extend({
  data: z.array(
    hookIdentity.extend({ url: z.string().optional(), secret: z.string().optional() })
  )
});
const campaignIdentity = hookIdentity.extend({ name: z.string().optional() });
const campaignPage = z.object({
  data: z.array(campaignIdentity),
  pagination: paging.optional()
});
const timestamp = z.string().datetime({ offset: true });
const envelope = z.object({
  secret: z.string(),
  data: z.object({
    uuid: resourceId,
    type: z.string().min(1),
    createdAt: timestamp,
    source: z.string().min(1),
    data: hookIdentity.catchall(z.unknown()),
    diff: z.record(z.string(), z.unknown()).optional()
  })
});
const outputSchema = z.object({
  eventId: resourceId,
  eventType: z.string(),
  createdAt: timestamp,
  campaignUuid: resourceId,
  resourceId,
  resource: envelope.shape.data.shape.data,
  diff: envelope.shape.data.shape.diff
});
const eventSchema = outputSchema;
const pageSize = 20;
const maxDiscoveryPages = 5;
const maxCleanupPages = 10;
const listToken = z.object({
  offset: z
    .number()
    .int()
    .positive()
    .max(maxDiscoveryPages * pageSize),
  pages: z.number().int().positive().lt(maxDiscoveryPages)
});
const ok = { status: 200, body: '' };
const maxAgeMs = 5 * 60 * 60_000;
const maxFutureMs = 5 * 60_000;

const nextOffset = (
  page: { data: unknown[]; pagination?: z.infer<typeof paging> },
  offset: number,
  limit: number
) => {
  const meta = page.pagination;
  const step = meta?.limit ?? limit;
  if (
    (meta?.offset !== undefined && meta.offset !== offset) ||
    step > limit ||
    page.data.length > step
  )
    throw createApiServiceError('Raisely returned inconsistent webhook pagination.');
  const next = offset + step;
  const hasMore =
    meta?.nextUrl !== undefined
      ? Boolean(meta.nextUrl)
      : meta?.total !== undefined
        ? next < meta.total
        : page.data.length === step;
  return hasMore ? next : null;
};

const campaignExists = async (client: RaiselyClient, campaignUuid: string) => {
  const result = parseWithServiceError(
    z.object({ data: campaignIdentity }),
    await client.getCampaign(campaignUuid, { private: true }),
    'Raisely returned an invalid campaign.'
  );
  if (result.data.uuid !== campaignUuid)
    throw createApiServiceError('Raisely returned a different campaign.');
};

const findCreatedHook = async (
  client: RaiselyClient,
  campaignUuid: string,
  url: string,
  secret: string
) => {
  let offset: number | null = 0;
  for (let pages = 0; offset !== null && pages < maxCleanupPages; pages++) {
    const page = parseWithServiceError(
      recoveryPage,
      await client.listWebhooks(campaignUuid, offset, pageSize),
      'Raisely returned an invalid webhook list.'
    );
    const matching = page.data.find(
      item => item.url === url && timingSafeStringEqual(secret, item.secret)
    );
    if (matching) return matching.uuid;
    offset = nextOffset(page, offset, pageSize);
  }
  return undefined;
};

export const campaignEvents = triggerGroup(spec, {
  key: 'campaign_events',
  name: 'Raisely Campaign Events',
  description: 'Receive events from campaigns managed by the connected Raisely account.',
  eventSchema
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        const token =
          ctx.input.pageToken == null
            ? { offset: 0, pages: 0 }
            : parseWithServiceError(
                listToken,
                ctx.input.pageToken,
                'Invalid Raisely campaign page token.'
              );
        const client = new RaiselyClient(ctx.auth);
        const page = parseWithServiceError(
          campaignPage,
          await client.listCampaigns({
            offset: token.offset,
            limit: pageSize,
            sort: 'uuid',
            order: 'asc',
            private: true,
            pruneConfig: true
          }),
          'Raisely returned an invalid campaign page.'
        );
        const next = nextOffset(page, token.offset, pageSize);
        const targets: SlateWebhookTarget[] = [];
        for (const [campaignUuid, campaign] of new Map(
          page.data.map(item => [item.uuid, item])
        )) {
          try {
            parseWithServiceError(
              hookPage,
              await client.listWebhooks(campaignUuid, 0, 1),
              'Raisely returned an invalid webhook list.'
            );
          } catch (error) {
            const status = getUpstreamErrorStatus(error);
            if (status === 403 || status === 404) continue;
            throw error;
          }
          targets.push({
            webhookTargetIdentifier: campaignUuid,
            name: campaign.name || campaignUuid,
            metadata: { campaignUuid },
            webhookTargetPayload: { campaignUuid },
            targetOwnership: 'multi_user' as const
          });
        }
        const pages = token.pages + 1;
        const partial =
          next !== null && (pages >= maxDiscoveryPages || next > maxDiscoveryPages * pageSize);
        if (partial) ctx.warn('raisely_webhook_discovery_capped');
        return {
          targets,
          nextPageToken: next === null || partial ? null : { offset: next, pages },
          ...(partial ? { isPartial: true } : {})
        };
      },
      webhookRegister: async ctx => {
        const { campaignUuid } = parseWithServiceError(
          campaignTarget,
          ctx.input.webhookTargetPayload,
          'Invalid Raisely campaign target.'
        );
        if (campaignUuid !== ctx.input.webhookTargetIdentifier)
          throw createApiServiceError('The Raisely campaign target changed.');
        const url = parseWithServiceError(
          httpsUrl,
          ctx.input.webhookUrl,
          'Raisely requires an HTTPS webhook URL.'
        );
        const client = new RaiselyClient(ctx.auth);
        await campaignExists(client, campaignUuid);
        const secret = randomBytes(32).toString('hex');
        const attemptCleanup = async (uuid?: string) => {
          try {
            const found = uuid ?? (await findCreatedHook(client, campaignUuid, url, secret));
            if (found) await client.deleteWebhook(found);
            else ctx.warn('raisely_webhook_create_cleanup_unconfirmed');
          } catch {
            ctx.warn('raisely_webhook_create_cleanup_unconfirmed');
          }
        };
        let raw: unknown;
        try {
          raw = await client.createWebhook({
            url,
            campaignUuid,
            secret,
            events: [...subscriptions]
          });
        } catch (error) {
          const status = getUpstreamErrorStatus(error);
          if (status === undefined || status >= 500) await attemptCleanup();
          throw error;
        }
        const saved = z.object({ data: webhook }).safeParse(raw);
        if (
          !saved.success ||
          saved.data.data.campaignUuid !== campaignUuid ||
          saved.data.data.url !== url ||
          !timingSafeStringEqual(secret, saved.data.data.secret) ||
          saved.data.data.events.length !== subscriptions.size ||
          new Set(saved.data.data.events).size !== subscriptions.size ||
          saved.data.data.events.some(event => !subscriptions.has(event))
        ) {
          const created = z.object({ data: hookIdentity }).safeParse(raw);
          await attemptCleanup(created.data?.data.uuid);
          throw createApiServiceError(
            'Raisely did not return the requested webhook configuration.'
          );
        }
        const webhookUuid = saved.data.data.uuid;
        return {
          webhookRegistrationIdentifier: webhookUuid,
          webhookRegistrationPayload: { campaignUuid, webhookUuid, secret, url }
        };
      },
      webhookUnregister: async ctx => {
        const saved = parseWithServiceError(
          registration,
          ctx.input.webhookRegistrationPayload,
          'Invalid Raisely webhook registration.'
        );
        if (
          ctx.input.webhookRegistrationIdentifier &&
          ctx.input.webhookRegistrationIdentifier !== saved.webhookUuid
        )
          throw createApiServiceError('The Raisely webhook identifier changed.');
        const client = new RaiselyClient(ctx.auth);
        await campaignExists(client, saved.campaignUuid);
        try {
          await client.deleteWebhook(saved.webhookUuid);
        } catch (error) {
          const status = getUpstreamErrorStatus(error);
          if (status !== 404 && status !== 410) throw error;
          let offset: number | null = 0;
          for (let pages = 0; offset !== null && pages < maxCleanupPages; pages++) {
            const page = parseWithServiceError(
              hookPage,
              await client.listWebhooks(saved.campaignUuid, offset, pageSize),
              'Raisely returned an invalid webhook list.'
            );
            if (page.data.some(item => item.uuid === saved.webhookUuid)) throw error;
            offset = nextOffset(page, offset, pageSize);
          }
          if (offset !== null) throw error;
        }
      }
    },
    process: async ctx => {
      const { request, webhookRegistrationPayload } = ctx.input;
      const reject = (reason: string, status: number) => {
        ctx.warn(`raisely_webhook_${reason}`);
        return skipWebhook(`raisely_webhook_${reason}`, {
          status,
          body: '',
          ...(status === 405 ? { headers: { Allow: 'POST' } } : {})
        });
      };
      const saved = registration.safeParse(webhookRegistrationPayload);
      if (!saved.success) return reject('registration_invalid', 500);
      if (request.method !== 'POST') return reject('method_invalid', 405);
      let raw: unknown;
      try {
        const bytes = await request.arrayBuffer();
        if (bytes.byteLength === 0) {
          if (
            !timingSafeStringEqual(
              `Bearer ${saved.data.secret}`,
              request.headers.get('authorization')
            )
          )
            return reject('secret_invalid', 401);
          return { events: [], response: ok };
        }
        raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
      } catch {
        return reject('body_invalid', 400);
      }
      // Raisely authenticates the default JSON event envelope with a shared secret, not a MAC.
      const credential = z.object({ secret: z.string() }).safeParse(raw);
      if (
        !credential.success ||
        !timingSafeStringEqual(saved.data.secret, credential.data.secret)
      )
        return reject('secret_invalid', 401);
      const parsed = envelope.safeParse(raw);
      if (!parsed.success) return reject('envelope_invalid', 400);
      const event = parsed.data.data;
      if (!subscriptions.has(event.type)) return reject('event_unsupported', 200);
      if (event.source !== `campaign:${saved.data.campaignUuid}`) {
        if (event.source.startsWith('campaign:')) return reject('campaign_mismatch', 403);
        // The secret already identifies this campaign's webhook.
        ctx.warn('raisely_webhook_unexpected_source');
      }
      const age = Date.now() - Date.parse(event.createdAt);
      if (age > maxAgeMs || age < -maxFutureMs) return reject('timestamp_stale', 401);
      return {
        events: [
          {
            idempotencyKey: event.uuid,
            matchers: [], // Automatic groups route by verified target subscription.
            payload: {
              eventId: event.uuid,
              eventType: event.type,
              campaignUuid: saved.data.campaignUuid,
              createdAt: event.createdAt,
              resourceId: event.data.uuid,
              resource: event.data,
              diff: event.diff
            }
          }
        ],
        response: ok
      };
    }
  })
  .routingMatchers(async () => []) // Automatic subscriptions route by campaign target.
  .build();

const declare = (key: keyof typeof families, name: string, description: string) =>
  SlateTrigger.create(spec, { key, name, description })
    .triggerGroup(campaignEvents)
    .input(eventSchema)
    .output(outputSchema)
    .eventAttributes(['campaignUuid', 'resourceId', 'eventType'])
    .matches(payload => {
      const event = eventSchema.safeParse(payload);
      return event.success && families[key].includes(event.data.eventType);
    })
    .map(async ({ input }) => ({ id: input.eventId, type: input.eventType, output: input }))
    .build();

export const raiselyTriggers = [
  declare('donation_event', 'Donation Event', 'A campaign donation changed.'),
  declare(
    'subscription_event',
    'Subscription Event',
    'A recurring gift or its billing status changed.'
  ),
  declare(
    'profile_event',
    'Fundraising Profile Event',
    'A fundraising profile, membership, total, or badge changed.'
  ),
  declare(
    'supporter_event',
    'Supporter Event',
    'A supporter in the campaign was created or updated.'
  ),
  declare('order_event', 'Order Event', 'A campaign order was created or succeeded.'),
  declare('post_event', 'Post Event', 'A fundraising post was created, updated, or deleted.')
];
