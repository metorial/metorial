import { SlateTrigger, skipWebhook, timingSafeStringEqual, triggerGroup } from 'slates';
import { z } from 'zod';
import { spec } from '../spec';
import { eventFamilies } from './events';
import {
  listTargets,
  register,
  registrationSchema,
  secretHeader,
  unregister
} from './registration';

// https://www.datocms.com/docs/general-concepts/webhooks#the-http-payload
let resourceIdentitySchema = z.object({ id: z.string().min(1), type: z.string().min(1) });
let resourceSchema = resourceIdentitySchema.loose();
let envelopeSchema = z.object({
  site_id: z.string().min(1),
  webhook_id: z.string().min(1),
  webhook_call_id: z.string().min(1),
  environment: z.string().min(1),
  is_environment_primary: z.boolean(),
  event_triggered_at: z.iso.datetime({ offset: true }),
  entity_type: z.string().min(1),
  event_type: z.string().min(1),
  entity: resourceSchema,
  previous_entity: resourceSchema.nullish(),
  related_entities: z.array(resourceSchema).optional()
});
let selectorSchema = envelopeSchema
  .pick({ entity_type: true, event_type: true })
  .extend({ entity: resourceIdentitySchema });

export let contentEvents = triggerGroup(spec, {
  key: 'content_events',
  name: 'Content and Deployment Events',
  description:
    'Watch records, uploads, environment promotion, and deployments in a DatoCMS environment.',
  eventSchema: envelopeSchema
})
  .webhook({
    autoRegistration: {
      webhookTargetList: ctx =>
        listTargets(ctx.auth.token, ctx.config.environment, ctx.input.pageToken),
      webhookRegister: ctx =>
        register(ctx.auth.token, ctx.config.environment, ctx.input, reason =>
          ctx.warn({ message: 'DatoCMS did not confirm webhook cleanup.', reason })
        ),
      webhookUnregister: ctx =>
        unregister(ctx.auth.token, ctx.input.webhookRegistrationPayload)
    },
    process: async ctx => {
      let skip = (reason: string, status: number, headers?: Record<string, string>) => {
        let code = `datocms_webhook_${reason}`;
        if (status >= 400)
          ctx.warn({ message: 'DatoCMS webhook rejected.', reason: code, status });
        else ctx.info({ message: 'DatoCMS webhook ignored.', reason: code });
        return skipWebhook(code, { status, headers, body: '' });
      };
      let saved = registrationSchema.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success) return skip('registration_invalid', 500);
      let { request } = ctx.input;
      if (request.method !== 'POST') return skip('method_invalid', 405, { Allow: 'POST' });
      // DatoCMS documents configured headers, not a signature or signed timestamp.
      if (!timingSafeStringEqual(saved.data.secret, request.headers.get(secretHeader))) {
        return skip('secret_invalid', 401);
      }

      let json: unknown;
      try {
        json = JSON.parse(
          new TextDecoder('utf-8', { fatal: true }).decode(await request.arrayBuffer())
        );
      } catch {
        return skip('json_invalid', 400);
      }
      let payload = envelopeSchema.safeParse(json);
      if (!payload.success) return skip('envelope_invalid', 400);
      let event = payload.data;
      if (
        event.site_id !== saved.data.siteId ||
        event.webhook_id !== saved.data.hookId ||
        (saved.data.environment === null
          ? !event.is_environment_primary
          : event.environment !== saved.data.environment)
      ) {
        return skip('target_mismatch', 403);
      }
      if (
        !eventFamilies.some(
          ({ entity, actions }) =>
            entity === event.entity_type &&
            actions.some(([action]) => action === event.event_type)
        )
      ) {
        return skip('event_unsupported', 200);
      }
      if (event.entity.type !== event.entity_type) return skip('entity_invalid', 400);
      return {
        // The verified registration determines routing for automatic webhooks.
        events: [{ payload: event, matchers: [], idempotencyKey: event.webhook_call_id }],
        response: { status: 200, body: '' }
      };
    }
  })
  .routingMatchers(async () => [])
  .build();

let outputSchema = z.object({
  projectId: z.string(),
  environment: z.string(),
  isPrimaryEnvironment: z.boolean(),
  entityId: z.string(),
  entityType: z.string(),
  action: z.string(),
  occurredAt: z.string(),
  entity: resourceSchema,
  previousEntity: resourceSchema.nullish(),
  relatedEntities: z.array(resourceSchema)
});

export let contentTriggers = eventFamilies.flatMap(({ entity, actions, resource }) =>
  actions.map(([action, key, name]) =>
    SlateTrigger.create(spec, {
      key,
      name,
      description: `Receive the ${action} event for a DatoCMS ${resource.toLowerCase()}.`
    })
      .triggerGroup(contentEvents)
      .input(envelopeSchema)
      .output(outputSchema)
      .eventAttributes(['environment', 'entityId', 'entityType', 'action'])
      .matches(payload => {
        let result = selectorSchema.safeParse(payload);
        return (
          result.success &&
          result.data.entity_type === entity &&
          result.data.entity.type === entity &&
          result.data.event_type === action
        );
      })
      .map(async ({ input }) => ({
        type: `${entity}.${action}`,
        id: input.webhook_call_id,
        output: {
          projectId: input.site_id,
          environment: input.environment,
          isPrimaryEnvironment: input.is_environment_primary,
          entityId: input.entity.id,
          entityType: entity,
          action,
          occurredAt: input.event_triggered_at,
          entity: input.entity,
          previousEntity: input.previous_entity,
          relatedEntities: input.related_entities ?? []
        }
      }))
      .build()
  )
);
