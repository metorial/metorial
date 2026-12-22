import { createHash } from 'node:crypto';
import {
  createApiServiceError,
  getUpstreamErrorStatus,
  isApiErrorRecord,
  type SlateWebhookTarget,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

export const entities = ['Account', 'Contact', 'Lead', 'Opportunity'] as const;
export const actions = ['create', 'update', 'delete'] as const;
const idSchema = z.string().regex(/^[A-Za-z0-9_-]+$/);
const targetSchema = z.object({
  site: z.url(),
  userId: idSchema,
  entity: z.enum(entities),
  action: z.enum(actions)
});
const registrationSchema = targetSchema.extend({
  hookId: idSchema,
  secretKey: z.string().min(1),
  url: z.url()
});
const hookIdentitySchema = z.object({ id: idSchema });
const recordSchema = z.object({ id: idSchema }).passthrough();
export const eventSchema = z.object({
  entity: targetSchema.shape.entity,
  action: targetSchema.shape.action,
  deliveryKey: z.string().min(1),
  record: recordSchema
});

type Target = z.infer<typeof targetSchema>;
const identifier = (target: Target) =>
  JSON.stringify([target.site, target.userId, target.entity, target.action]);
const eventName = (target: Target) => `${target.entity}.${target.action}`;
const unavailable = (error: unknown) =>
  [403, 404].includes(getUpstreamErrorStatus(error) ?? 0);

function normalizeSite(site: string) {
  const parsed = targetSchema.shape.site.safeParse(site);
  if (!parsed.success) throw createApiServiceError('Enter a valid EspoCRM instance URL.');
  const url = new URL(parsed.data);
  if (
    !['https:', 'http:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw createApiServiceError(
      'Enter an EspoCRM instance URL without credentials, query, or fragment.'
    );
  }
  return url.href.replace(/\/+$/, '');
}

function hookMatches(hook: unknown, id: string, url: string, target: Target) {
  return (
    isApiErrorRecord(hook) &&
    hook.id === id &&
    hook.url === url &&
    hook.event === eventName(target) &&
    hook.userId === target.userId
  );
}

export const recordEvents = triggerGroup(spec, {
  key: 'record_events',
  name: 'Record Events',
  description: 'Receive account, contact, lead, and opportunity changes from EspoCRM.',
  eventSchema
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        if (ctx.input.pageToken !== null)
          throw createApiServiceError('Invalid EspoCRM page token.');
        const targets: SlateWebhookTarget[] = [];
        const site = normalizeSite(ctx.config.siteUrl);
        const client = new Client({ siteUrl: site, auth: ctx.auth });
        const user = await client.getCurrentUser();
        if (user.type !== 'api') return { targets, nextPageToken: null };
        const userId = idSchema.safeParse(user.id);
        if (!userId.success) {
          throw createApiServiceError('EspoCRM did not return a valid user ID.');
        }
        try {
          await client.listWebhooks();
        } catch (error) {
          if (!unavailable(error)) throw error;
          return { targets, nextPageToken: null };
        }
        for (const entity of entities) {
          try {
            await client.listRecords(entity, { maxSize: 1 });
          } catch (error) {
            if (unavailable(error)) continue;
            throw error;
          }
          for (const action of actions) {
            const target = { site, userId: userId.data, entity, action };
            targets.push({
              webhookTargetIdentifier: identifier(target),
              webhookTargetPayload: target,
              name: eventName(target),
              metadata: { entity, action },
              // EspoCRM evaluates each delivery using the webhook owner's ACL.
              targetOwnership: 'single_user'
            });
          }
        }
        return { targets, nextPageToken: null };
      },
      webhookRegister: async ctx => {
        const { webhookTargetPayload, webhookTargetIdentifier, webhookUrl } = ctx.input;
        const parsed = targetSchema.safeParse(webhookTargetPayload);
        const site = normalizeSite(ctx.config.siteUrl);
        if (
          !parsed.success ||
          parsed.data.site !== site ||
          identifier(parsed.data) !== webhookTargetIdentifier
        ) {
          throw createApiServiceError(
            'The EspoCRM webhook target no longer matches this connection.'
          );
        }
        const url = z.url({ protocol: /^https$/ }).safeParse(webhookUrl);
        if (!url.success || new URL(url.data).username || new URL(url.data).password) {
          throw createApiServiceError(
            'EspoCRM callbacks require an HTTPS URL without credentials.'
          );
        }
        const target = parsed.data;
        const client = new Client({ siteUrl: site, auth: ctx.auth });
        const user = await client.getCurrentUser();
        if (user.type !== 'api' || user.id !== target.userId) {
          throw createApiServiceError('The EspoCRM webhook target belongs to another user.');
        }
        const created = await client.createWebhook(eventName(target), url.data);
        const identity = hookIdentitySchema.safeParse(created);
        if (!identity.success) {
          throw createApiServiceError('EspoCRM did not return an ID for the created webhook.');
        }
        const hookId = identity.data.id;
        try {
          const saved = await client.getRecord('Webhook', hookId);
          const registration = registrationSchema.safeParse({
            ...target,
            hookId,
            url: url.data,
            secretKey: created.secretKey
          });
          if (
            !registration.success ||
            !hookMatches(saved, hookId, url.data, target) ||
            saved.isActive !== true
          ) {
            throw createApiServiceError(
              'EspoCRM did not return the requested active webhook.'
            );
          }
          return {
            webhookRegistrationIdentifier: hookId,
            webhookRegistrationPayload: registration.data
          };
        } catch (error) {
          await client.deleteWebhook(hookId);
          throw error;
        }
      },
      webhookUnregister: async ctx => {
        const parsed = registrationSchema.safeParse(ctx.input.webhookRegistrationPayload);
        const site = normalizeSite(ctx.config.siteUrl);
        if (!parsed.success || parsed.data.site !== site) {
          throw createApiServiceError(
            'Invalid EspoCRM webhook registration for this instance.'
          );
        }
        const saved = parsed.data;
        const client = new Client({ siteUrl: site, auth: ctx.auth });
        const user = await client.getCurrentUser();
        if (user.id !== saved.userId && user.type !== 'admin' && user.type !== 'super-admin') {
          throw createApiServiceError('This EspoCRM user cannot remove the saved webhook.');
        }
        try {
          // Verify before deleting so a reused ID or another account cannot be removed.
          const hook = await client.getRecord('Webhook', saved.hookId);
          if (!hookMatches(hook, saved.hookId, saved.url, saved)) {
            throw createApiServiceError('The saved EspoCRM webhook identity has changed.');
          }
          await client.deleteWebhook(saved.hookId);
        } catch (error) {
          if (getUpstreamErrorStatus(error) !== 404) throw error;
          const result = await client.listWebhooks(saved.hookId);
          if (result.total !== 0 || result.list.length !== 0) throw error;
        }
      }
    },
    process: async ctx => {
      const { request, webhookRegistrationPayload } = ctx.input;
      const reject = (reason: string, status: number) => {
        ctx.warn({ message: 'EspoCRM webhook ignored', reason });
        return skipWebhook(`espocrm_webhook_${reason}`, {
          status,
          ...(status === 405 ? { headers: { Allow: 'POST' } } : {})
        });
      };
      const registration = registrationSchema.safeParse(webhookRegistrationPayload);
      if (!registration.success) return reject('registration_invalid', 500);
      if (request.method !== 'POST') return reject('method_not_allowed', 405);
      const currentSignature = request.headers.get('Signature');
      const signature = currentSignature ?? request.headers.get('X-Signature');
      if (!signature || !/^[A-Za-z0-9+/]+={0,2}$/.test(signature)) {
        return reject('signature_invalid', 401);
      }
      const signed = Buffer.from(signature, 'base64');
      const split = signed.indexOf(58);
      const digest = signed.subarray(split + 1);
      const { hookId, secretKey, entity, action } = registration.data;
      if (
        signed.toString('base64') !== signature ||
        split < 1 ||
        (currentSignature
          ? !/^[a-f0-9]{64}$/.test(digest.toString('latin1'))
          : digest.length !== 32)
      ) {
        return reject('signature_invalid', 401);
      }
      if (signed.subarray(0, split).toString('latin1') !== hookId) {
        return reject('hook_mismatch', 403);
      }
      const bytes = new Uint8Array(await request.arrayBuffer());
      if (
        !verifyHmacSignature({
          secret: secretKey,
          payload: bytes,
          signature: currentSignature ? digest.toString('latin1') : digest.toString('base64'),
          digest: currentSignature ? 'hex' : 'base64'
        })
      ) {
        return reject('signature_invalid', 401);
      }
      let raw: unknown;
      try {
        raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
      } catch {
        return reject('json_invalid', 400);
      }
      const records = z.array(recordSchema).safeParse(raw);
      if (!records.success) return reject('payload_invalid', 400);

      // Neither the signed protocol nor process identifies a receipt. Expansion's
      // receipt ID would also change on provider retries, defeating replay dedup.
      // Independent byte-identical batches therefore coalesce, but repeated rows
      // within a single batch stay distinct.
      const batch = createHash('sha256').update(bytes).digest('hex');
      return {
        response: { status: 200 },
        events: records.data.map((record, index) => {
          const deliveryKey = `${hookId}:${batch}:${index}`;
          return {
            idempotencyKey: deliveryKey,
            matchers: [],
            payload: { entity, action, record, deliveryKey }
          };
        })
      };
    }
  })
  // Automatic webhooks route to subscriptions for the verified hook target.
  .routingMatchers(async () => [])
  .build();
