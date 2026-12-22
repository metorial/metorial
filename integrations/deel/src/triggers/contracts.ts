import { randomBytes } from 'node:crypto';
import {
  createApiServiceError,
  getUpstreamErrorStatus,
  parseWithServiceError,
  rememberPageToken,
  SlateTrigger,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const eventTypes = ['contract.created', 'contract.status.updated'] as const;
const uuid = z.uuid();
const target = z.object({
  organizationId: uuid,
  environment: z.enum(['production', 'sandbox'])
});
const registration = target.extend({
  hookId: uuid,
  secret: z.string().regex(/^[a-f0-9]{64}$/)
});
const organization = z.object({
  data: z.tuple([z.object({ id: uuid, name: z.string() })])
});
const hookIdentity = z.object({ data: z.object({ id: uuid }) });
const hook = z.object({
  data: z.object({
    id: uuid,
    url: z.string(),
    events: z.array(z.string()),
    status: z.literal('enabled'),
    api_version: z.literal('v2'),
    signing_key: z.string(),
    include_child_orgs: z.boolean().nullish()
  })
});
const hookList = z.object({
  data: z.array(hookIdentity.shape.data),
  cursor: z.string().min(1).nullish()
});
const inventoryPage = hookList.extend({
  data: z.array(hookIdentity.shape.data.extend({ url: z.string().min(1) }))
});
const hookProof = z.object({
  data: z.object({ id: uuid, signing_key: z.string() })
});
const envelope = z.object({
  data: z.object({
    meta: z.object({
      event_type: z.string().min(1),
      organization_id: uuid,
      tracking_id: z.string().min(1).optional(),
      event_id: z.string().min(1).optional()
    }),
    resource: z.unknown()
  }),
  timestamp: z.iso.datetime({ offset: true })
});
const resource = z.looseObject({
  id: z.string().min(1),
  status: z.string().nullish(),
  title: z.string().nullish()
});
const output = z.object({
  organizationId: uuid,
  contractId: z.string(),
  status: z.string().nullish(),
  title: z.string().nullish(),
  deliveredAt: z.string(),
  contract: resource
});
const event = output.extend({ type: z.enum(eventTypes), deliveryId: z.string().min(1) });
const targetId = (value: z.infer<typeof target>) =>
  `${value.environment}:${value.organizationId}`;
const parseOrganization = async (client: Client) =>
  parseWithServiceError(
    organization,
    await client.getWebhookOrganization(),
    'Deel did not identify one organization.'
  ).data[0];
const badPermission = (error: unknown) =>
  [403, 404].includes(getUpstreamErrorStatus(error) ?? 0);

async function inventory(client: Client) {
  const found: z.infer<typeof inventoryPage>['data'] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  for (let page = 0; page < 10; page++) {
    const result: z.infer<typeof inventoryPage> = parseWithServiceError(
      inventoryPage,
      await client.listWebhooks({ limit: 100, cursor }),
      'Deel returned an invalid webhook list.'
    );
    found.push(...result.data);
    if (!result.cursor) return found;
    if (!rememberPageToken(seen, result.cursor)) break;
    cursor = result.cursor;
  }
  throw createApiServiceError(
    'Could not inspect every Deel webhook (10-page limit or repeated cursor). Inspect the exact callback URL in the Deel Developer Center.'
  );
}

const reconcileError = (url: string, organizationId: string) =>
  createApiServiceError(
    `Could not establish ownership of the Deel webhook for organization ${organizationId} at ${url}. In Developer Center → Webhooks, compare the exact URL and event set (${eventTypes.join(', ')}). Remove it only if you confirm it belongs to this failed setup, then retry. Leave other subscriptions untouched.`,
    { reason: 'deel_webhook_reconcile' }
  );
async function remove(client: Client, hookId: string) {
  try {
    parseWithServiceError(
      z.object({ data: z.object({ deleted: z.literal(true) }) }),
      await client.deleteWebhook(hookId),
      'Deel did not confirm webhook removal.'
    );
  } catch (error) {
    if (getUpstreamErrorStatus(error) !== 404) throw error;
    const seen = new Set<string>();
    let cursor: string | null = null;
    for (let page = 0; page < 10; page++) {
      const result: z.infer<typeof hookList> = parseWithServiceError(
        hookList,
        await client.listWebhooks({ limit: 100, cursor: cursor ?? undefined }),
        'Deel returned an invalid webhook list.'
      );
      if (result.data.some(item => item.id === hookId)) throw error;
      if (!result.cursor) return;
      if (!rememberPageToken(seen, result.cursor)) throw error;
      cursor = result.cursor;
    }
    throw error;
  }
}

export const contractEvents = triggerGroup(spec, {
  key: 'contract_events',
  name: 'Contract Events',
  eventSchema: event
})
  .webhook({
    autoRegistration: {
      async webhookTargetList(ctx) {
        if (ctx.input.pageToken != null)
          throw createApiServiceError('Deel has one webhook target per connection.');
        const client = new Client({ ...ctx.auth, ...ctx.config });
        try {
          const current = await parseOrganization(client);
          parseWithServiceError(
            hookList,
            await client.listWebhooks({ limit: 1 }),
            'Deel returned an invalid webhook list.'
          );
          const payload = { organizationId: current.id, environment: ctx.config.environment };
          return {
            targets: [
              {
                webhookTargetIdentifier: targetId(payload),
                webhookTargetPayload: payload,
                name: current.name,
                metadata: { organizationId: current.id },
                targetOwnership: 'multi_user'
              }
            ],
            nextPageToken: null
          };
        } catch (error) {
          if (badPermission(error)) return { targets: [], nextPageToken: null };
          throw error;
        }
      },
      async webhookRegister(ctx) {
        const saved = parseWithServiceError(
          target,
          ctx.input.webhookTargetPayload,
          'Invalid Deel organization target.'
        );
        const client = new Client({ ...ctx.auth, ...ctx.config });
        if (
          saved.environment !== ctx.config.environment ||
          targetId(saved) !== ctx.input.webhookTargetIdentifier ||
          (await parseOrganization(client)).id !== saved.organizationId
        )
          throw createApiServiceError(
            'The Deel connection does not match the selected organization.'
          );
        const url = z.url({ protocol: /^https$/ }).safeParse(ctx.input.webhookUrl);
        if (!url.success) throw createApiServiceError('Deel needs an HTTPS webhook URL.');
        const prior = await inventory(client);
        const before = new Set(prior.map(item => item.id));
        if (prior.some(item => item.url === url.data))
          throw reconcileError(url.data, saved.organizationId);

        const secret = randomBytes(32).toString('hex');
        let response: unknown;
        try {
          response = await client.createWebhook({
            url: url.data,
            name: 'Contract events',
            events: [...eventTypes],
            status: 'enabled',
            api_version: 'v2',
            signing_key: secret,
            include_child_orgs: false
          });
        } catch (error) {
          const status = getUpstreamErrorStatus(error);
          if (status !== undefined && status < 500 && status !== 408 && status !== 409)
            throw error;
        }
        const parsed = hookIdentity.safeParse(response);
        let hookId = parsed.data?.data.id;
        if (!hookId) {
          // A lost response can be recovered only for a new exact URL whose signing
          // key readback proves it was created by this request.
          const matches = await inventory(client).catch(() => {
            throw reconcileError(url.data, saved.organizationId);
          });
          const candidates = matches.filter(
            item => item.url === url.data && !before.has(item.id)
          );
          if (candidates.length !== 1) throw reconcileError(url.data, saved.organizationId);
          hookId = candidates[0]?.id;
        }
        if (!hookId || before.has(hookId))
          throw reconcileError(url.data, saved.organizationId);
        const readback = await client.getWebhook(hookId).catch(() => {
          throw reconcileError(url.data, saved.organizationId);
        });
        const proof = hookProof.safeParse(readback);
        if (
          !proof.success ||
          proof.data.data.id !== hookId ||
          proof.data.data.signing_key !== secret
        )
          throw reconcileError(url.data, saved.organizationId);
        const config = hook.safeParse(readback);
        const data = config.data?.data;
        if (
          !data ||
          data.url !== url.data ||
          data.include_child_orgs === true ||
          data.events.length !== eventTypes.length ||
          !eventTypes.every(type => data.events.includes(type))
        ) {
          await remove(client, hookId);
          throw createApiServiceError(
            'Deel did not save the requested webhook configuration.'
          );
        }
        return {
          webhookRegistrationIdentifier: hookId,
          webhookRegistrationPayload: { ...saved, hookId, secret }
        };
      },
      async webhookUnregister(ctx) {
        const saved = parseWithServiceError(
          registration,
          ctx.input.webhookRegistrationPayload,
          'Invalid saved Deel webhook.'
        );
        const client = new Client({ ...ctx.auth, ...ctx.config });
        if (
          saved.environment !== ctx.config.environment ||
          (await parseOrganization(client)).id !== saved.organizationId
        )
          throw createApiServiceError('The Deel connection does not own this webhook.');
        await remove(client, saved.hookId);
      }
    },
    async process(ctx) {
      const reject = (reason: string, status: number) => {
        const code = `deel_webhook_${reason}`;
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
      const signature = request.headers.get('x-deel-signature');
      if (!signature || !/^[a-f0-9]{64}$/.test(signature))
        return reject('signature_invalid', 401);
      const raw = Buffer.from(await request.arrayBuffer());
      if (
        !verifyHmacSignature({
          secret: saved.data.secret,
          signature,
          digest: 'hex',
          payload: Buffer.concat([Buffer.from('POST'), raw])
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
      const {
        data: { meta, resource: rawResource },
        timestamp
      } = parsed.data;
      if (meta.organization_id !== saved.data.organizationId)
        return reject('organization_mismatch', 403);
      // Deel signs a fresh delivery time on every retry.
      if (Math.abs(Date.now() - Date.parse(timestamp)) > 300_000)
        return reject('timestamp_stale', 401);
      const type = z.enum(eventTypes).safeParse(meta.event_type);
      if (!type.success) return reject('event_unsupported', 200);
      const deliveryId = meta.tracking_id ?? meta.event_id;
      const rawContract =
        Array.isArray(rawResource) && rawResource.length === 1 ? rawResource[0] : rawResource;
      const contract = resource.safeParse(
        rawContract &&
          typeof rawContract === 'object' &&
          'contract_id' in rawContract &&
          !('id' in rawContract)
          ? { ...rawContract, id: rawContract.contract_id }
          : rawContract
      );
      if (!contract.success || !deliveryId) return reject('event_invalid', 400);
      const payload = {
        type: type.data,
        deliveryId,
        organizationId: meta.organization_id,
        contractId: contract.data.id,
        status: contract.data.status,
        title: contract.data.title,
        contract: contract.data,
        deliveredAt: timestamp
      };
      // Target subscriptions route automatic deliveries.
      return {
        events: [{ payload, idempotencyKey: deliveryId, matchers: [] }],
        response: { status: 200, body: '' }
      };
    }
  })
  .routingMatchers(async () => [])
  .build();

function contractTrigger(type: (typeof eventTypes)[number], key: string, name: string) {
  const input = event.extend({ type: z.literal(type) });
  return SlateTrigger.create(spec, { key, name })
    .triggerGroup(contractEvents)
    .input(input)
    .output(output)
    .eventAttributes(['organizationId', 'contractId', 'status'])
    .matches(payload => input.safeParse(payload).success)
    .map(async ({ input: { deliveryId, type, ...output } }) => ({
      type,
      id: deliveryId,
      output
    }))
    .build();
}

export const contractCreated = contractTrigger(
  'contract.created',
  'contract_created',
  'Contract Created'
);
export const contractStatusUpdated = contractTrigger(
  'contract.status.updated',
  'contract_status_updated',
  'Contract Status Updated'
);
