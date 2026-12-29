import {
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { planetscaleServiceError } from '../lib/errors';
import { spec } from '../spec';

const slug = z.string().regex(/^[A-Za-z0-9_-]+$/);
const databaseSchema = z.object({ id: slug, name: slug });
const targetSchema = z.object({ organization: slug, database: slug, databaseId: slug });
const registrationSchema = targetSchema.extend({ webhookId: slug, secret: z.string().min(1) });
const hookIdentity = z.object({ id: slug, url: z.string() });
const createdHook = hookIdentity.extend({
  secret: z.string().min(1),
  enabled: z.literal(true),
  expires_at: z.null().optional(),
  events: z.tuple([z.literal('branch.ready')])
});
const pageNumber = z.number().int().positive();
const deliverySchema = z.object({
  timestamp: z.number().int().positive().max(253402300799),
  event: z.string(),
  organization: slug,
  database: slug,
  resource: z.unknown()
});
const branchSchema = z.object({ id: slug, name: z.string().min(1) });
const eventSchema = targetSchema.extend({
  branchId: slug,
  branchName: z.string().min(1),
  readyAt: z.string()
});
const eventId = (e: z.infer<typeof eventSchema>) =>
  `${e.organization}:${e.databaseId}:${e.branchId}:ready`;
const targetId = (t: z.infer<typeof targetSchema>) => `${t.organization}:${t.databaseId}`;
const upstreamStatus = (error: unknown) =>
  z.object({ data: z.object({ upstreamStatus: z.number() }) }).safeParse(error).data?.data
    .upstreamStatus;

const checkDatabase = async (
  client: Client,
  target: z.infer<typeof targetSchema>,
  organization: string
) => {
  if (organization !== target.organization)
    throw planetscaleServiceError('PlanetScale organization mismatch.');
  const found = databaseSchema.safeParse(await client.getDatabase(target.database));
  if (
    !found.success ||
    found.data.id !== target.databaseId ||
    found.data.name !== target.database
  ) {
    throw planetscaleServiceError('PlanetScale database identity changed.');
  }
};

const findWebhook = async (
  client: Client,
  database: string,
  match: (hook: z.infer<typeof hookIdentity>) => boolean
) => {
  let page = 1;
  for (let i = 0; i < 5; i++) {
    const listing = await client.listWebhooks(database, { page, perPage: 25 });
    const list = z
      .object({ data: z.array(hookIdentity), nextPage: pageNumber.nullable() })
      .safeParse(listing);
    if (!list.success)
      throw planetscaleServiceError('PlanetScale returned an invalid webhook list.');
    const hit = list.data.data.find(match);
    if (hit) return hit;
    const next = list.data.nextPage;
    if (next === null) return null;
    if (next !== page + 1) break;
    page = next;
  }
  throw planetscaleServiceError('Could not verify the PlanetScale webhook list.');
};

// https://planetscale.com/docs/api/webhooks
// https://planetscale.com/docs/api/webhook-events#branch-ready
export const planetscaleDatabaseEvents = triggerGroup(spec, {
  key: 'database_events',
  name: 'Database Events',
  description: 'Receive notifications when a PlanetScale database branch becomes ready.',
  eventSchema
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        const organization = parseWithServiceError(
          slug,
          ctx.config.organization,
          'PlanetScale organization'
        );
        const page =
          ctx.input.pageToken === null
            ? 1
            : parseWithServiceError(
                pageNumber.max(10),
                ctx.input.pageToken,
                'PlanetScale database page'
              );
        const client = new Client({ ...ctx.auth, organization });
        const listing = await client.listDatabases({ page, perPage: 100 }).catch(error => {
          if ([403, 404].includes(upstreamStatus(error) ?? 0)) {
            ctx.warn('planetscale_webhook_access_denied');
            return null;
          }
          throw error;
        });
        if (!listing) return { targets: [], nextPageToken: null, isPartial: true };
        const result = z
          .object({
            data: z.array(databaseSchema),
            nextPage: pageNumber.nullable()
          })
          .safeParse(listing);
        if (
          !result.success ||
          (result.data.nextPage !== null && result.data.nextPage !== page + 1)
        ) {
          throw planetscaleServiceError('PlanetScale returned an invalid database page.');
        }
        const targets = new Map(
          result.data.data.map(db => {
            const target = { organization, database: db.name, databaseId: db.id };
            return [
              db.id,
              {
                webhookTargetIdentifier: targetId(target),
                webhookTargetPayload: target,
                name: db.name,
                metadata: target,
                targetOwnership: 'multi_user' as const
              }
            ];
          })
        );
        const partial = page === 10 && result.data.nextPage !== null;
        if (partial) ctx.warn('planetscale_webhook_database_discovery_limit');
        return {
          targets: [...targets.values()],
          nextPageToken: partial ? null : result.data.nextPage,
          isPartial: partial
        };
      },
      webhookRegister: async ctx => {
        const target = parseWithServiceError(
          targetSchema,
          ctx.input.webhookTargetPayload,
          'PlanetScale database target'
        );
        const organization = parseWithServiceError(
          slug,
          ctx.config.organization,
          'PlanetScale organization'
        );
        if (ctx.input.webhookTargetIdentifier !== targetId(target))
          throw planetscaleServiceError('PlanetScale database target mismatch.');
        const url = z.url({ protocol: /^https$/ }).safeParse(ctx.input.webhookUrl);
        if (!url.success || new URL(url.data).username || new URL(url.data).password) {
          throw planetscaleServiceError('A credential-free HTTPS webhook URL is required.');
        }
        const client = new Client({ ...ctx.auth, organization });
        await checkDatabase(client, target, organization);
        const previous = await findWebhook(
          client,
          target.database,
          hook => hook.url === url.data
        );
        const raw = previous
          ? await client.getWebhook(target.database, previous.id)
          : await client.createWebhook(target.database, {
              url: url.data,
              enabled: true,
              events: ['branch.ready']
            });
        const parsed = createdHook.safeParse(raw);
        if (
          !parsed.success ||
          parsed.data.url !== url.data ||
          (previous && parsed.data.id !== previous.id)
        ) {
          const identifiable = z.object({ id: slug }).safeParse(raw);
          if (!previous && identifiable.success)
            await client.deleteWebhook(target.database, identifiable.data.id);
          throw planetscaleServiceError(
            'Could not verify the PlanetScale webhook configuration and signing secret.'
          );
        }
        return {
          webhookRegistrationIdentifier: parsed.data.id,
          webhookRegistrationPayload: {
            ...target,
            webhookId: parsed.data.id,
            secret: parsed.data.secret
          }
        };
      },
      webhookUnregister: async ctx => {
        const saved = parseWithServiceError(
          registrationSchema,
          ctx.input.webhookRegistrationPayload,
          'PlanetScale webhook registration'
        );
        const organization = parseWithServiceError(
          slug,
          ctx.config.organization,
          'PlanetScale organization'
        );
        const client = new Client({ ...ctx.auth, organization });
        await checkDatabase(client, saved, organization);
        try {
          await client.deleteWebhook(saved.database, saved.webhookId);
        } catch (error) {
          if (
            upstreamStatus(error) !== 404 ||
            (await findWebhook(client, saved.database, hook => hook.id === saved.webhookId))
          )
            throw error;
        }
      }
    },
    process: async ctx => {
      const { request } = ctx.input;
      const skip = (reason: string, status: number, headers?: Record<string, string>) => {
        const code = `planetscale_webhook_${reason}`;
        if (status >= 400) ctx.warn(code);
        return skipWebhook(code, { status, headers });
      };
      const registration = registrationSchema.safeParse(ctx.input.webhookRegistrationPayload);
      if (!registration.success) return skip('registration_invalid', 500);
      const saved = registration.data;
      if (request.method !== 'POST') return skip('method_not_allowed', 405, { Allow: 'POST' });
      const signature = request.headers.get('x-planetscale-signature');
      if (!signature || !/^[a-f0-9]{64}$/.test(signature))
        return skip('signature_invalid', 401);
      const raw = await request
        .arrayBuffer()
        .then(buffer => new Uint8Array(buffer))
        .catch(() => null);
      if (!raw) return skip('body_unreadable', 400);
      if (
        !verifyHmacSignature({ secret: saved.secret, signature, payload: raw, digest: 'hex' })
      ) {
        return skip('signature_invalid', 401);
      }
      let body: unknown;
      try {
        body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        return skip('json_invalid', 400);
      }
      const delivery = deliverySchema.safeParse(body);
      if (!delivery.success) return skip('envelope_invalid', 400);
      const event = delivery.data;
      if (Math.abs(Math.floor(Date.now() / 1000) - event.timestamp) > 900)
        return skip('timestamp_outside_window', 401);
      // The webhook's own secret identifies the database. Its name can change.
      if (event.organization !== saved.organization) {
        return skip('database_mismatch', 403);
      }
      if (event.event === 'webhook.test') {
        const db = z.object({ id: slug }).safeParse(event.resource);
        if (!db.success || db.data.id !== saved.databaseId)
          return skip('database_mismatch', 403);
        return { events: [], response: { status: 200 } };
      }
      if (event.event !== 'branch.ready') return skip('event_unsupported', 200);
      const branch = branchSchema.safeParse(event.resource);
      if (!branch.success) return skip('envelope_invalid', 400);
      const payload = {
        organization: saved.organization,
        database: event.database,
        databaseId: saved.databaseId,
        branchId: branch.data.id,
        branchName: branch.data.name,
        readyAt: new Date(event.timestamp * 1000).toISOString()
      };
      // Automatic deliveries are routed by the verified registration, not matchers.
      return {
        events: [{ payload, idempotencyKey: eventId(payload), matchers: [] }],
        response: { status: 200 }
      };
    }
  })
  .routingMatchers(async () => [])
  .build();

export const planetscaleBranchReady = SlateTrigger.create(spec, {
  key: 'branch_ready',
  name: 'Branch Ready',
  description: 'A new PlanetScale branch is ready to connect.'
})
  .triggerGroup(planetscaleDatabaseEvents)
  .input(eventSchema)
  .output(eventSchema)
  .eventAttributes(['organization', 'databaseId', 'branchId'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input }) => ({
    id: eventId(input),
    type: 'planetscale.branch.ready',
    output: input
  }))
  .build();
