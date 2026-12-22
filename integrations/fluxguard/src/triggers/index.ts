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
import { FluxguardClient } from '../lib/client';
import { spec } from '../spec';

const id = z.string().min(1);
const target = z.object({ orgId: id });
const registration = target.extend({ hookId: id, secret: z.string().trim().min(1) });
const hookIdentity = z.object({
  id: id.optional(),
  webhookId: id.optional()
});
const hook = hookIdentity
  .extend({
    url: z.string().nullish(),
    secret: z.string().nullish()
  })
  .refine(value => Boolean(value.id ?? value.webhookId));
const captureTime = z.union([z.iso.datetime({ offset: true }), z.number().int().positive()]);
const eventSchema = z.looseObject({
  url: z.url(),
  capturedAt: captureTime,
  comparisonType: z.string().nullish(),
  orgId: id.nullish(),
  site: z.looseObject({ id }),
  session: z.looseObject({ id }),
  page: z.looseObject({ id })
});
const output = z.object({
  orgId: id,
  siteId: id,
  sessionId: id,
  pageId: id,
  url: z.url(),
  capturedAt: captureTime,
  comparisonType: z.string().nullish(),
  details: eventSchema
});
const receivedEvent = eventSchema.extend({ orgId: id });
const account = async (client: FluxguardClient) => {
  const parsed = parseWithServiceError(
    z.object({
      orgId: id.nullish(),
      id: id.nullish(),
      orgName: z.string().nullish(),
      name: z.string().nullish()
    }),
    await client.getAccount(),
    'Fluxguard returned invalid organization data.'
  );
  const orgId = parsed.orgId ?? parsed.id;
  if (!orgId) throw createApiServiceError('Fluxguard did not return an organization ID.');
  return { orgId, name: parsed.orgName || parsed.name || 'Fluxguard organization' };
};
const listHooks = async (client: FluxguardClient) =>
  parseWithServiceError(
    z.array(hook),
    await client.listWebhooks(),
    'Fluxguard returned an invalid webhook list.'
  );
const hookId = (value: z.infer<typeof hookIdentity>) => value.id ?? value.webhookId;
const eventId = (event: z.infer<typeof receivedEvent>) =>
  JSON.stringify([
    event.orgId,
    event.site.id,
    event.session.id,
    event.page.id,
    event.capturedAt
  ]);

export const pageEvents = triggerGroup(spec, {
  key: 'page_events',
  name: 'Page Events',
  description: 'Receives notifications when Fluxguard detects changes on monitored pages.',
  eventSchema: receivedEvent
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        if (ctx.input.pageToken != null) {
          throw createApiServiceError('Invalid Fluxguard target page token.');
        }
        const client = new FluxguardClient(ctx.auth.token);
        try {
          const current = await account(client);
          await listHooks(client);
          return {
            targets: [
              {
                webhookTargetIdentifier: current.orgId,
                targetOwnership: 'multi_user',
                name: current.name,
                metadata: { orgId: current.orgId },
                webhookTargetPayload: { orgId: current.orgId }
              }
            ],
            nextPageToken: null
          };
        } catch (error) {
          const status = getUpstreamErrorStatus(error);
          if (status === 403 || status === 404) return { targets: [], nextPageToken: null };
          throw error;
        }
      },
      webhookRegister: async ctx => {
        const saved = parseWithServiceError(
          target,
          ctx.input.webhookTargetPayload,
          'Invalid Fluxguard organization target.'
        );
        const client = new FluxguardClient(ctx.auth.token);
        const { orgId } = await account(client);
        if (orgId !== saved.orgId || orgId !== ctx.input.webhookTargetIdentifier) {
          throw createApiServiceError(
            'The Fluxguard connection no longer matches the target organization.'
          );
        }
        const url = z.url({ protocol: /^https$/ }).safeParse(ctx.input.webhookUrl);
        if (!url.success || new URL(url.data).username || new URL(url.data).password) {
          throw createApiServiceError(
            'The Fluxguard webhook requires an HTTPS URL without embedded credentials.'
          );
        }
        const webhookUrl = url.data;
        const existing = new Set((await listHooks(client)).map(hookId));
        const rollBackUnidentifiedHook = async () => {
          const candidates = (await listHooks(client)).filter(
            candidate => !existing.has(hookId(candidate)) && candidate.url === webhookUrl
          );
          const candidateId = candidates[0] && hookId(candidates[0]);
          if (candidates.length === 1 && candidateId) await client.deleteWebhook(candidateId);
          if (candidates.length > 1) ctx.warn('fluxguard_webhook_rollback_ambiguous');
        };
        let response: unknown;
        try {
          response = await client.createWebhook(webhookUrl);
        } catch (error) {
          const status = getUpstreamErrorStatus(error);
          if (status === undefined || status === 408 || status >= 500) {
            await rollBackUnidentifiedHook();
          }
          throw error;
        }
        const created = z.union([id, hookIdentity]).safeParse(response);
        const createdId = created.success
          ? typeof created.data === 'string'
            ? created.data
            : hookId(created.data)
          : undefined;
        if (!createdId) {
          await rollBackUnidentifiedHook();
          throw createApiServiceError('Fluxguard did not return a webhook ID.');
        }
        if (existing.has(createdId)) {
          throw createApiServiceError('Fluxguard returned a pre-existing webhook ID.');
        }
        try {
          const matches = (await listHooks(client)).filter(
            candidate => hookId(candidate) === createdId
          );
          const actual = matches[0];
          const secret = registration.shape.secret.safeParse(actual?.secret);
          if (matches.length !== 1 || actual?.url !== webhookUrl || !secret.success) {
            throw createApiServiceError(
              'Fluxguard did not confirm the requested webhook URL and signing secret.'
            );
          }
          return {
            webhookRegistrationIdentifier: createdId,
            webhookRegistrationPayload: { orgId, hookId: createdId, secret: secret.data }
          };
        } catch (error) {
          await client.deleteWebhook(createdId);
          throw error;
        }
      },
      webhookUnregister: async ctx => {
        const saved = parseWithServiceError(
          registration,
          ctx.input.webhookRegistrationPayload,
          'Invalid saved Fluxguard webhook registration.'
        );
        const client = new FluxguardClient(ctx.auth.token);
        if ((await account(client)).orgId !== saved.orgId) {
          throw createApiServiceError(
            'The Fluxguard connection does not match the saved webhook organization.'
          );
        }
        try {
          await client.deleteWebhook(saved.hookId);
        } catch (error) {
          if (getUpstreamErrorStatus(error) !== 404) throw error;
          if (
            (await listHooks(client)).some(candidate => hookId(candidate) === saved.hookId)
          ) {
            throw error;
          }
        }
      }
    },
    process: async ctx => {
      const { request, webhookRegistrationPayload } = ctx.input;
      const skip = (reason: string, status: number, headers?: Record<string, string>) => {
        const code = `fluxguard_webhook_${reason}`;
        ctx.warn(code);
        return skipWebhook(code, { status, headers, body: '' });
      };
      const saved = registration.safeParse(webhookRegistrationPayload);
      if (!saved.success) return skip('registration_invalid', 500);
      if (request.method !== 'POST') return skip('method_invalid', 405, { Allow: 'POST' });
      const parts = request.headers
        .get('fluxguard-signature')
        ?.split(',')
        .map(part => part.trim());
      const timestamp = parts?.find(part => /^t=[0-9]{1,12}$/.test(part))?.slice(2);
      const signature = parts?.find(part => /^v1=[a-f0-9]{64}$/.test(part))?.slice(3);
      if (parts?.length !== 2 || !timestamp || !signature)
        return skip('signature_invalid', 401);
      if (Math.abs(Date.now() / 1000 - Number(timestamp)) > 60)
        return skip('signature_stale', 401);
      let raw: Uint8Array;
      try {
        raw = new Uint8Array(await request.arrayBuffer());
      } catch {
        return skip('body_unreadable', 400);
      }
      if (
        !verifyHmacSignature({
          secret: saved.data.secret,
          payload: Buffer.concat([Buffer.from(`${timestamp}.`), raw]),
          digest: 'hex',
          signature
        })
      ) {
        return skip('signature_invalid', 401);
      }
      let json: unknown;
      try {
        json = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        return skip('json_invalid', 400);
      }
      const parsed = eventSchema.safeParse(json);
      if (!parsed.success) return skip('event_invalid', 400);
      // The per-hook key authenticates the hook; Fluxguard's example does not always contain orgId.
      if (parsed.data.orgId != null && parsed.data.orgId !== saved.data.orgId) {
        return skip('organization_mismatch', 403);
      }
      const payload = { ...parsed.data, orgId: saved.data.orgId };
      return {
        events: [{ payload, matchers: [], idempotencyKey: eventId(payload) }],
        response: { status: 200, body: '' }
      };
    }
  })
  // Automatic webhook deliveries route through target subscriptions.
  .routingMatchers(async () => [])
  .build();

export const pageChanged = SlateTrigger.create(spec, {
  key: 'page_changed',
  name: 'Page Changed',
  description: 'Receives a detected change and its capture details for a monitored page.'
})
  .triggerGroup(pageEvents)
  .input(receivedEvent)
  .output(output)
  .eventAttributes(['orgId', 'siteId', 'sessionId', 'pageId', 'comparisonType'])
  .matches(payload => receivedEvent.safeParse(payload).success)
  .map(async ({ input }) => ({
    id: eventId(input),
    type: 'page.changed',
    output: {
      orgId: input.orgId,
      siteId: input.site.id,
      sessionId: input.session.id,
      pageId: input.page.id,
      url: input.url,
      capturedAt: input.capturedAt,
      comparisonType: input.comparisonType,
      details: input
    }
  }))
  .build();
