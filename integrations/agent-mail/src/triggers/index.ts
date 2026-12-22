import {
  createApiServiceError,
  getUpstreamErrorStatus,
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { spec } from '../spec';
import { type Scope, scopeSchema, TriggerClient } from './client';
import { decodeEvent, definitions, envelope, outputSchema } from './event-schemas';
import {
  mayRegister,
  register,
  registrationSchema,
  resolveScope,
  targetId,
  unregister
} from './registration';

const target = (scope: Scope, eventTypes: string[]) =>
  JSON.stringify([targetId(scope), eventTypes]);

export const agentMailEvents = triggerGroup(spec, {
  key: 'agent_mail_events',
  name: 'AgentMail Events',
  eventSchema: envelope
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        if (ctx.input.pageToken !== null)
          throw createApiServiceError('Invalid AgentMail target page token.');
        try {
          const client = new TriggerClient(ctx.auth.token);
          const { scope, permissions, eventTypes } = await resolveScope(
            client,
            ctx.config.podId
          );
          return {
            targets: mayRegister(permissions)
              ? [
                  {
                    webhookTargetIdentifier: target(scope, eventTypes),
                    webhookTargetPayload: scope,
                    targetOwnership: 'single_user',
                    metadata: { scope: scope.scope },
                    name: `AgentMail ${scope.scope} ${scope.scopeId}`
                  }
                ]
              : [],
            nextPageToken: null
          };
        } catch (error) {
          if ([403, 404].includes(getUpstreamErrorStatus(error) ?? 0)) {
            return { targets: [], nextPageToken: null };
          }
          throw error;
        }
      },
      webhookRegister: async ctx => {
        const client = new TriggerClient(ctx.auth.token);
        const saved = parseWithServiceError(
          scopeSchema,
          ctx.input.webhookTargetPayload,
          'Invalid AgentMail webhook target.'
        );
        const { scope, permissions, eventTypes } = await resolveScope(
          client,
          ctx.config.podId
        );
        if (
          !mayRegister(permissions) ||
          targetId(scope) !== targetId(saved) ||
          ctx.input.webhookTargetIdentifier !== target(scope, eventTypes)
        ) {
          throw createApiServiceError(
            'AgentMail webhook target or permissions changed since discovery.'
          );
        }
        return register(client, scope, eventTypes, ctx.input.webhookUrl);
      },
      webhookUnregister: async ctx => {
        const saved = parseWithServiceError(
          registrationSchema,
          ctx.input.webhookRegistrationPayload,
          'Invalid saved AgentMail webhook.'
        );
        const client = new TriggerClient(ctx.auth.token);
        // Check the credential's effective scope against the saved target, not current configuration.
        await unregister(client, saved);
        return {};
      }
    },
    process: async ctx => {
      const skip = (code: string, status: number, headers?: Record<string, string>) => {
        const reason = `agentmail_webhook_${code}`;
        if (status >= 400) ctx.warn({ reason, message: 'AgentMail delivery rejected.' });
        return skipWebhook(reason, { status, headers, body: '' });
      };
      const registration = registrationSchema.safeParse(ctx.input.webhookRegistrationPayload);
      if (!registration.success) return skip('registration_invalid', 500);
      const saved = registration.data;
      const request = ctx.input.request;
      if (request.method !== 'POST') return skip('method_not_allowed', 405, { Allow: 'POST' });
      const deliveryId = request.headers.get('svix-id');
      const timestamp = request.headers.get('svix-timestamp');
      const signatures = request.headers.get('svix-signature');
      if (
        !deliveryId ||
        !/^[A-Za-z0-9_-]+$/.test(deliveryId) ||
        !timestamp ||
        !/^\d{1,12}$/.test(timestamp) ||
        !signatures
      ) {
        return skip('signature_missing_or_malformed', 401);
      }
      const candidates = signatures
        .split(/ +/)
        .filter(value => /^v1,[A-Za-z0-9+/]{43}=$/.test(value));
      if (!candidates.length) return skip('signature_missing_or_malformed', 401);
      if (Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) > 300) {
        return skip('signature_stale', 401);
      }
      const raw = Buffer.from(await request.arrayBuffer());
      const signatureInput = Buffer.concat([Buffer.from(`${deliveryId}.${timestamp}.`), raw]);
      const secret = Buffer.from(saved.secret.slice(6), 'base64');
      if (
        !candidates.some(signature =>
          verifyHmacSignature({
            secret,
            payload: signatureInput,
            digest: 'base64',
            signature,
            prefix: 'v1,'
          })
        )
      )
        return skip('signature_invalid', 401);

      let payload: unknown;
      try {
        payload = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        return skip('body_invalid', 400);
      }
      const parsed = envelope.safeParse(payload);
      if (!parsed.success) return skip('payload_invalid', 400);
      if (
        !saved.eventTypes.includes(parsed.data.event_type) ||
        !Object.hasOwn(definitions, parsed.data.event_type)
      ) {
        return skip('event_unsupported', 200);
      }
      const decoded = decodeEvent(parsed.data);
      if (!decoded) return skip('payload_invalid', 400);
      // The endpoint-specific Svix key authenticates deliveries without explicit scope IDs.
      if (
        (decoded.organizationId && decoded.organizationId !== saved.organizationId) ||
        (saved.scope === 'inbox' && decoded.inboxId !== saved.scopeId) ||
        (saved.podId && decoded.podId && decoded.podId !== saved.podId)
      )
        return skip('identity_mismatch', 403);
      return {
        // Automatic registration routes by its target subscription.
        events: [{ payload: parsed.data, matchers: [], idempotencyKey: decoded.eventId }],
        response: { status: 200, body: '' }
      };
    }
  })
  .routingMatchers(async () => [])
  .build();

export const agentMailTriggers = Object.entries(definitions).map(([type, definition]) =>
  SlateTrigger.create(spec, { key: definition.key, name: definition.name })
    .triggerGroup(agentMailEvents)
    .input(envelope)
    .output(outputSchema)
    .eventAttributes([
      'eventType',
      'inboxId',
      'messageId',
      'threadId',
      'domainId',
      'calendarEventId'
    ])
    .matches(payload => decodeEvent(payload)?.eventType === type)
    .map(async ctx => {
      const output = parseWithServiceError(
        outputSchema,
        decodeEvent(ctx.input),
        'Invalid AgentMail event.'
      );
      if (output.eventType !== type)
        throw createApiServiceError('The event does not match this AgentMail trigger.');
      return { type, id: output.eventId, output };
    })
    .build()
);
