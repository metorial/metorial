import { createHash, randomBytes } from 'node:crypto';
import {
  createApiServiceError,
  getUpstreamErrorStatus,
  parseWithServiceError,
  SlateTrigger,
  type SlateWebhookTarget,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { Client, connectionApiBaseUrl } from '../lib/client';
import { spec } from '../spec';

const text = z.string().min(1);
const target = z.object({ baseUrl: text, organization: text });
const registration = target.extend({
  hookName: z.string().regex(/^events-[a-f0-9]{24}$/),
  secret: z.string().regex(/^[a-f0-9]{64}$/)
});
const filters = ['stack_created', 'stack_deleted', 'update_succeeded', 'update_failed'];
const kinds = [
  'stack.created',
  'stack.deleted',
  'stack.update.succeeded',
  'stack.update.failed'
] as const;
const bodySchema = z
  .object({
    organization: z.object({ githubLogin: text }).passthrough(),
    projectName: text,
    stackName: text,
    action: text.optional(),
    kind: text.optional(),
    result: text.optional(),
    updateUrl: text.optional(),
    isPreview: z.boolean().optional()
  })
  .passthrough();
const output = z.object({
  organization: text,
  projectName: text,
  stackName: text,
  payload: bodySchema
});
const eventSchema = output.extend({ id: text, type: z.enum(kinds) });
const pingSchema = z.object({ timestamp: z.number().int().positive(), message: text });
const matchingType = (header: string, payload: z.output<typeof bodySchema>) => {
  if (header === 'stack') {
    if (payload.action === 'created') return 'stack.created';
    if (payload.action === 'deleted') return 'stack.deleted';
  }
  // Pulumi also delivers Terraform state pushes on these filters as imports.
  if (
    header === 'stack_update' &&
    !payload.isPreview &&
    ['update', 'import'].includes(payload.kind ?? '')
  ) {
    if (payload.result === 'succeeded') return 'stack.update.succeeded';
    if (payload.result === 'failed') return 'stack.update.failed';
  }
};
const occurrenceKey = (type: string, payload: z.output<typeof bodySchema>) => {
  const parsed = z.string().url().safeParse(payload.updateUrl);
  if (!parsed.success) return;
  const url = new URL(parsed.data);
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    !/\/updates\/[^/]+\/?$/.test(url.pathname)
  )
    return;
  // The provider signs the JSON body, not the delivery headers. Use the signed
  // update URL's resource identity; URL decorations do not identify a new run.
  return `update-${createHash('sha256')
    .update(
      JSON.stringify([
        type,
        payload.organization.githubLogin,
        payload.projectName,
        payload.stackName,
        url.origin,
        url.pathname.replace(/\/$/, '')
      ])
    )
    .digest('hex')}`;
};
const identity = (value: z.output<typeof target>) =>
  JSON.stringify([value.baseUrl, value.organization]);
const clientFor = (auth: { token: string; baseUrl?: string }, config: unknown) =>
  new Client({ token: auth.token, baseUrl: connectionApiBaseUrl(auth, config) });
const ensureIdentity = async (client: Client, value: z.output<typeof target>) => {
  if (
    client.baseUrl !== value.baseUrl ||
    !(await client.getCurrentUser()).organizations.some(
      o => o.githubLogin === value.organization
    )
  )
    throw createApiServiceError(
      'The Pulumi organization is no longer available to this connection.'
    );
};
const remove = async (client: Client, org: string, name: string) => {
  try {
    await client.deleteOrgWebhook(org, name);
  } catch (error) {
    if (getUpstreamErrorStatus(error) !== 404) throw error;
    const hooks = await client.listOrgWebhooks(org);
    if (hooks.some(hook => hook.name === name)) throw error;
  }
};

export const stackEvents = triggerGroup(spec, {
  key: 'stack_events',
  name: 'Stack Events',
  description: 'Watch stack creation, deletion, and update results in Pulumi Cloud.',
  eventSchema
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        const client = clientFor(ctx.auth, ctx.config);
        const offset = parseWithServiceError(
          z.number().int().min(0).max(45).multipleOf(5),
          ctx.input.pageToken === null ? 0 : ctx.input.pageToken,
          'Invalid Pulumi organization page token.'
        );
        const profile = await client.getCurrentUser();
        const organizations = [
          ...new Map(profile.organizations.map(o => [o.githubLogin, o])).values()
        ]
          .filter(o => o.githubLogin)
          .sort((a, b) => a.githubLogin.localeCompare(b.githubLogin));
        const targets: SlateWebhookTarget[] = [];
        for (const org of organizations.slice(offset, offset + 5)) {
          try {
            await client.listOrgWebhooks(org.githubLogin);
          } catch (error) {
            if ([403, 404].includes(Number(getUpstreamErrorStatus(error)))) continue;
            throw error;
          }
          const value = { baseUrl: client.baseUrl, organization: org.githubLogin };
          targets.push({
            webhookTargetIdentifier: identity(value),
            webhookTargetPayload: value,
            name: org.name || org.githubLogin,
            metadata: { organization: org.githubLogin },
            targetOwnership: 'multi_user' as const
          });
        }
        const hasMore = organizations.length > offset + 5;
        const isPartial = hasMore && offset + 5 === 50;
        if (isPartial)
          ctx.warn({
            message: 'Pulumi organization discovery capped.',
            reason: 'pulumi_discovery_limit'
          });
        return {
          targets,
          nextPageToken: hasMore && !isPartial ? offset + 5 : null,
          isPartial
        };
      },
      webhookRegister: async ctx => {
        const client = clientFor(ctx.auth, ctx.config);
        const value = parseWithServiceError(
          target,
          ctx.input.webhookTargetPayload,
          'Invalid Pulumi webhook target.'
        );
        if (identity(value) !== ctx.input.webhookTargetIdentifier)
          throw createApiServiceError('Pulumi webhook target identifier does not match.');
        await ensureIdentity(client, value);
        const url = z.string().url().safeParse(ctx.input.webhookUrl);
        if (
          !url.success ||
          !url.data.startsWith('https://') ||
          /[?#]/.test(url.data) ||
          new URL(url.data).username ||
          new URL(url.data).password
        )
          throw createApiServiceError(
            'Use an HTTPS callback URL without credentials, query, or fragment.'
          );
        const hookName = `events-${randomBytes(12).toString('hex')}`;
        const secret = randomBytes(32).toString('hex');
        let hook: Awaited<ReturnType<Client['createOrgWebhook']>>;
        try {
          hook = await client.createOrgWebhook(value.organization, {
            name: hookName,
            displayName: 'Stack events',
            payloadUrl: url.data,
            format: 'raw',
            active: true,
            filters,
            secret
          });
        } catch (error) {
          // A successful HTTP response may not decode. The client-supplied name still identifies it.
          const hooks = await client.listOrgWebhooks(value.organization);
          if (hooks.some(h => h.name === hookName))
            await remove(client, value.organization, hookName);
          throw error;
        }
        if (
          hook.name !== hookName ||
          hook.organizationName !== value.organization ||
          hook.projectName ||
          hook.stackName ||
          hook.payloadUrl !== url.data ||
          !hook.active ||
          !hook.hasSecret ||
          hook.format !== 'raw' ||
          hook.groups?.length ||
          hook.filters?.length !== filters.length ||
          !filters.every(f => hook.filters?.includes(f))
        ) {
          // Delete the requested name, never a different name from an invalid response.
          await remove(client, value.organization, hookName);
          throw createApiServiceError(
            'Pulumi did not confirm the requested webhook configuration.'
          );
        }
        return {
          webhookRegistrationIdentifier: hookName,
          webhookRegistrationPayload: { ...value, hookName, secret }
        };
      },
      webhookUnregister: async ctx => {
        const saved = parseWithServiceError(
          registration,
          ctx.input.webhookRegistrationPayload,
          'Invalid Pulumi webhook registration.'
        );
        const client = clientFor(ctx.auth, ctx.config);
        await ensureIdentity(client, saved);
        await remove(client, saved.organization, saved.hookName);
      }
    },
    process: async ctx => {
      const { request } = ctx.input;
      const skip = (reason: string, status: number) => {
        ctx.warn({ message: 'Pulumi delivery ignored.', reason: `pulumi_webhook_${reason}` });
        return skipWebhook(`pulumi_webhook_${reason}`, {
          status,
          ...(status === 405 ? { headers: { Allow: 'POST' } } : {})
        });
      };
      const saved = registration.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success) return skip('registration_invalid', 500);
      if (request.method !== 'POST') return skip('method_invalid', 405);
      const signature = request.headers.get('Pulumi-Webhook-Signature');
      if (!signature || !/^[a-f0-9]{64}$/i.test(signature))
        return skip('signature_invalid', 401);
      const raw = new Uint8Array(await request.arrayBuffer());
      if (
        !verifyHmacSignature({
          secret: saved.data.secret,
          payload: raw,
          signature: signature.toLowerCase(),
          digest: 'hex'
        })
      )
        return skip('signature_invalid', 401);
      let decoded: unknown;
      try {
        decoded = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        return skip('json_invalid', 400);
      }
      const kind = request.headers.get('Pulumi-Webhook-Kind');
      const deliveryId = request.headers.get('Pulumi-Webhook-ID');
      if (!deliveryId || !kind) return skip('headers_invalid', 400);
      if (kind === 'ping') {
        // Pings carry no organization; the per-hook secret authenticates them.
        if (!pingSchema.safeParse(decoded).success) return skip('envelope_invalid', 400);
        return { events: [], response: { status: 200 } };
      }
      const recipient = z
        .object({ organization: z.object({ githubLogin: text }) })
        .safeParse(decoded);
      if (!recipient.success) return skip('envelope_invalid', 400);
      if (recipient.data.organization.githubLogin !== saved.data.organization)
        return skip('target_mismatch', 403);
      if (kind !== 'stack' && kind !== 'stack_update') return skip('event_unsupported', 200);
      const parsed = bodySchema.safeParse(decoded);
      if (!parsed.success) return skip('envelope_invalid', 400);
      const type = matchingType(kind, parsed.data);
      if (!type) return skip('event_unsupported', 200);
      // The stack creation/deletion envelopes have no signed occurrence ID.
      const id = kind === 'stack_update' ? occurrenceKey(type, parsed.data) : deliveryId;
      if (!id) return skip('update_identity_invalid', 400);
      const { projectName, stackName } = parsed.data;
      return {
        events: [
          {
            payload: {
              id,
              type,
              organization: saved.data.organization,
              projectName,
              stackName,
              payload: parsed.data
            },
            matchers: [],
            idempotencyKey: id
          }
        ],
        response: { status: 200 }
      };
    }
  })
  // Automatic webhooks route by the verified organization target subscription.
  .routingMatchers(async () => [])
  .build();

export const triggers = (
  [
    ['stack_created', 'Stack Created', 'stack.created'],
    ['stack_deleted', 'Stack Deleted', 'stack.deleted'],
    ['stack_update_succeeded', 'Stack Update Succeeded', 'stack.update.succeeded'],
    ['stack_update_failed', 'Stack Update Failed', 'stack.update.failed']
  ] as const
).map(([key, name, type]) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(stackEvents)
    .input(eventSchema)
    .output(output)
    .matches(payload => eventSchema.safeParse(payload).data?.type === type)
    .eventAttributes(['organization', 'projectName', 'stackName'])
    .map(async ({ input: { id, type, ...output } }) => ({ id, type, output }))
    .build()
);
