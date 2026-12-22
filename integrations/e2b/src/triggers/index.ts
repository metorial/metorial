import { createHash, randomBytes } from 'node:crypto';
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
import { E2BClient, type WebhookConfig } from '../lib/client';
import { spec } from '../spec';

const families = {
  created: 'Sandbox Created',
  updated: 'Sandbox Updated',
  killed: 'Sandbox Killed',
  paused: 'Sandbox Paused',
  resumed: 'Sandbox Resumed',
  checkpointed: 'Sandbox Checkpointed'
} as const;
const eventTypes = Object.keys(families).map(key => `sandbox.lifecycle.${key}`);
const id = z.string().min(1);
const digest = z.string().regex(/^[0-9a-f]{64}$/);
const registration = z.object({ hookId: id, projectId: id, secret: digest, keyId: digest });
const target = z.object({ keyId: digest });
const event = z
  .object({
    id,
    version: id,
    type: id,
    timestamp: z.string().datetime({ offset: true }),
    event_category: id,
    event_label: id,
    event_data: z.record(z.string(), z.unknown()).nullish(),
    sandbox_id: id,
    sandbox_execution_id: id,
    sandbox_template_id: id,
    sandbox_build_id: id,
    sandbox_team_id: id,
    events_ttl_days: z.number().int().nonnegative().optional()
  })
  .passthrough();
const output = z.object({
  sandboxId: id,
  executionId: id,
  templateId: id,
  buildId: id,
  projectId: id,
  timestamp: z.string(),
  eventData: z.record(z.string(), z.unknown()).nullable()
});

// Project keys work even before the project has any hooks or sandbox events.
// E2B does not expose a self-project lookup with this auth method.
const keyId = (token: string) =>
  createHash('sha256').update('e2b-project-key:').update(token).digest('hex');
const targetId = (fingerprint: string) => `project-key:${fingerprint}`;
const lifecycleError = (message: string, parent?: unknown) =>
  createApiServiceError(message, { reason: 'e2b_webhook_lifecycle', parent });

const matchesConfig = (hook: WebhookConfig, name: string, url: string) =>
  hook.name === name &&
  hook.url === url &&
  hook.enabled &&
  hook.events.length === eventTypes.length &&
  eventTypes.every(type => hook.events.includes(type));

export const sandboxLifecycle = triggerGroup(spec, {
  key: 'sandbox_lifecycle',
  name: 'Sandbox Lifecycle',
  description: 'Watch lifecycle events for sandboxes in your E2B project.',
  eventSchema: event
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        if (ctx.input.pageToken !== null)
          throw lifecycleError('Invalid E2B target page token.');
        try {
          await new E2BClient(ctx.auth).listWebhooks();
        } catch (error) {
          if ([403, 404].includes(getUpstreamErrorStatus(error) ?? 0)) {
            return { targets: [], nextPageToken: null };
          }
          throw error;
        }
        const fingerprint = keyId(ctx.auth.token);
        return {
          targets: [
            {
              webhookTargetIdentifier: targetId(fingerprint),
              webhookTargetPayload: { keyId: fingerprint },
              targetOwnership: 'single_user' as const,
              name: 'E2B project',
              metadata: {}
            }
          ],
          nextPageToken: null
        };
      },
      webhookRegister: async ctx => {
        const selected = parseWithServiceError(
          target,
          ctx.input.webhookTargetPayload,
          'Invalid E2B webhook target.'
        );
        if (
          selected.keyId !== keyId(ctx.auth.token) ||
          ctx.input.webhookTargetIdentifier !== targetId(selected.keyId)
        ) {
          throw lifecycleError('The E2B webhook target no longer matches this project key.');
        }
        const url = parseWithServiceError(
          z.string().url(),
          ctx.input.webhookUrl,
          'Invalid E2B webhook URL.'
        );
        const parsedUrl = new URL(url);
        if (
          parsedUrl.protocol !== 'https:' ||
          parsedUrl.username ||
          parsedUrl.password ||
          parsedUrl.hash
        ) {
          throw lifecycleError(
            'Use an HTTPS E2B webhook URL without credentials or a fragment.'
          );
        }
        const client = new E2BClient(ctx.auth);
        const name = `Sandbox lifecycle ${randomBytes(12).toString('hex')}`;
        const secret = randomBytes(32).toString('hex');
        let created: WebhookConfig | undefined;
        try {
          created = await client.createWebhook({
            name,
            url,
            enabled: true,
            events: eventTypes,
            signatureSecret: secret
          });
          const current = await client.getWebhook(created.webhookId);
          if (
            !matchesConfig(created, name, url) ||
            !matchesConfig(current, name, url) ||
            current.webhookId !== created.webhookId ||
            current.teamId !== created.teamId
          )
            throw lifecycleError('E2B did not confirm the requested webhook configuration.');
        } catch (error) {
          // A malformed create response or timeout can hide a hook that was created.
          try {
            if (created) {
              await client.deleteWebhook(created.webhookId);
            } else {
              const hooks = await client.listWebhooks();
              for (const hook of hooks.filter(hook => hook.name === name)) {
                await client.deleteWebhook(hook.webhookId);
              }
            }
          } catch {
            throw lifecycleError(
              'E2B webhook registration failed and cleanup could not be confirmed.',
              error
            );
          }
          throw error;
        }
        return {
          webhookRegistrationIdentifier: created.webhookId,
          webhookRegistrationPayload: {
            hookId: created.webhookId,
            projectId: created.teamId,
            secret,
            keyId: selected.keyId
          }
        };
      },
      webhookUnregister: async ctx => {
        const saved = parseWithServiceError(
          registration,
          ctx.input.webhookRegistrationPayload,
          'Invalid saved E2B webhook.'
        );
        const client = new E2BClient(ctx.auth);
        const confirmAbsent = async () => {
          const hooks = await client.listWebhooks();
          return (
            (saved.keyId === keyId(ctx.auth.token) ||
              hooks.some(hook => hook.teamId === saved.projectId)) &&
            !hooks.some(hook => hook.webhookId === saved.hookId)
          );
        };
        try {
          const hook = await client.getWebhook(saved.hookId);
          if (hook.webhookId !== saved.hookId || hook.teamId !== saved.projectId) {
            throw lifecycleError('The E2B webhook belongs to a different project.');
          }
          await client.deleteWebhook(saved.hookId);
        } catch (error) {
          if (getUpstreamErrorStatus(error) === 404 && (await confirmAbsent())) return;
          throw error;
        }
      }
    },
    process: async ctx => {
      const { request, webhookRegistrationPayload } = ctx.input;
      const skip = (reason: string, status: number, headers?: Record<string, string>) => {
        const code = `e2b_webhook_${reason}`;
        ctx.warn(code);
        return skipWebhook(code, { status, body: '', headers });
      };
      const saved = registration.safeParse(webhookRegistrationPayload);
      if (!saved.success) return skip('registration_invalid', 500);
      if (request.method !== 'POST') return skip('method_invalid', 405, { Allow: 'POST' });
      const signature = request.headers.get('e2b-signature');
      if (
        !signature ||
        !/^[A-Za-z0-9+/]{43}$/.test(signature) ||
        request.headers.get('e2b-signature-version') !== 'v1'
      ) {
        return skip('signature_invalid', 401);
      }
      let payload: unknown;
      try {
        const bytes = new Uint8Array(await request.arrayBuffer());
        // E2B v1 specifies unpadded base64 SHA-256(secret + raw body), not HMAC.
        const expected = createHash('sha256')
          .update(saved.data.secret)
          .update(bytes)
          .digest('base64')
          .replace(/=+$/, '');
        if (!timingSafeStringEqual(expected, signature)) return skip('signature_invalid', 401);
        if (request.headers.get('e2b-webhook-id') !== saved.data.hookId)
          return skip('identity_mismatch', 403);
        payload = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
      } catch {
        return skip('json_invalid', 400);
      }
      const parsed = event.safeParse(payload);
      if (!parsed.success) return skip('payload_invalid', 400);
      if (parsed.data.sandbox_team_id !== saved.data.projectId)
        return skip('identity_mismatch', 403);
      if (
        parsed.data.version !== 'v2' ||
        parsed.data.event_category !== 'lifecycle' ||
        !eventTypes.includes(parsed.data.type)
      ) {
        return skip('event_unsupported', 200);
      }
      return {
        // Automatic groups are routed by target subscription, not payload matchers.
        events: [{ payload: parsed.data, matchers: [], idempotencyKey: parsed.data.id }],
        response: { status: 200, body: '' }
      };
    }
  })
  .routingMatchers(async () => [])
  .build();

export const sandboxTriggers = Object.entries(families).map(([key, name]) =>
  SlateTrigger.create(spec, { key: `sandbox_${key}`, name })
    .triggerGroup(sandboxLifecycle)
    .input(event)
    .output(output)
    .eventAttributes(['sandboxId', 'executionId', 'templateId'])
    .matches(payload => {
      const parsed = event.safeParse(payload);
      return (
        parsed.success &&
        parsed.data.version === 'v2' &&
        parsed.data.event_category === 'lifecycle' &&
        parsed.data.type === `sandbox.lifecycle.${key}`
      );
    })
    .map(async ({ input }) => ({
      type: input.type,
      id: input.id,
      output: {
        sandboxId: input.sandbox_id,
        executionId: input.sandbox_execution_id,
        templateId: input.sandbox_template_id,
        buildId: input.sandbox_build_id,
        projectId: input.sandbox_team_id,
        timestamp: input.timestamp,
        eventData: input.event_data ?? null
      }
    }))
    .build()
);
