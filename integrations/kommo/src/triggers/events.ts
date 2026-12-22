import { createApiServiceError, SlateTrigger, triggerGroup } from 'slates';
import { z } from 'zod';
import { KommoClient } from '../lib/client';
import { spec } from '../spec';

const families = {
  lead_added: ['Lead Created', 'lead.created', 'lead'],
  lead_status_changed: ['Lead Stage Changed', 'lead.stage_changed', 'lead'],
  contact_added: ['Contact Created', 'contact.created', 'contact'],
  task_completed: ['Task Completed', 'task.completed', 'task']
} as const;
const limit = 250;
const maxPages = 8;
const maxWindowSeconds = 3600;
const visibilityDelaySeconds = 60;
const id = z.number().int().positive();
const seconds = z.number().int().nonnegative();
const eventSchema = z.object({
  id: z.string().min(1),
  type: z.enum(['lead_added', 'lead_status_changed', 'contact_added', 'task_completed']),
  entity_id: id,
  entity_type: z.enum(['lead', 'contact', 'task']),
  created_by: seconds,
  created_at: seconds,
  account_id: id,
  value_before: z.array(z.unknown()),
  value_after: z.array(z.unknown())
});
const pageSchema = z.object({
  _embedded: z.object({ events: z.array(eventSchema).max(limit) }),
  _links: z.object({ next: z.object({ href: z.string().min(1) }).optional() }).optional()
});
const stateSchema = z.object({
  account: z.string(),
  from: seconds,
  retryUntil: seconds.optional()
});
const outputSchema = z.object({
  eventId: z.string(),
  entityId: id,
  entityType: eventSchema.shape.entity_type,
  accountId: id,
  createdBy: seconds,
  createdAt: z.string(),
  valueBefore: z.array(z.unknown()),
  valueAfter: z.array(z.unknown())
});

export const kommoEvents = triggerGroup(spec, {
  key: 'crm_events',
  name: 'CRM Events',
  description: 'Watch the Kommo event log for leads, contacts, and completed tasks.',
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    async pollEvents(ctx) {
      const client = new KommoClient(ctx.auth);
      const account = ctx.auth.subdomain?.toLowerCase() ?? '';
      const now = Math.floor(Date.now() / 1000);
      if (ctx.input.state === null)
        return { events: [], updatedState: { account, from: now } };

      const saved = stateSchema.safeParse(ctx.input.state);
      if (!saved.success || saved.data.account !== account)
        throw createApiServiceError('The event checkpoint does not match this Kommo account.');
      const { from, retryUntil } = saved.data;
      if (
        retryUntil !== undefined &&
        (retryUntil <= from || retryUntil - from > maxWindowSeconds)
      )
        throw createApiServiceError('The Kommo event checkpoint is invalid.');
      const until = Math.min(
        now - visibilityDelaySeconds,
        retryUntil ?? from + maxWindowSeconds
      );
      if (until <= from) return { events: [] };

      const seen = new Map<string, z.infer<typeof eventSchema>>();
      const filters = {
        types: Object.keys(families),
        createdAtFrom: Math.max(0, from - 1),
        createdAtTo: until
      };
      for (let page = 1; page <= maxPages; page++) {
        const result = pageSchema.safeParse(
          await client.listTriggerEvents(filters, { page, limit })
        );
        if (!result.success)
          throw createApiServiceError('Kommo returned an invalid event log page.');
        for (const event of result.data._embedded.events) {
          if (
            event.entity_type !== families[event.type][2] ||
            event.created_at < filters.createdAtFrom ||
            event.created_at > until
          )
            throw createApiServiceError(
              'Kommo returned events outside the requested event window.'
            );
          if (event.created_at >= from && event.created_at < until) seen.set(event.id, event);
        }
        if (!result.data._links?.next && result.data._embedded.events.length < limit) {
          const events = [...seen.values()]
            .sort((a, b) => a.created_at - b.created_at || a.id.localeCompare(b.id))
            .map(payload => ({ payload, idempotencyKey: payload.id }));
          return { events, updatedState: { account, from: until } };
        }
      }

      if (until - from === 1)
        throw createApiServiceError(
          'The Kommo event log exceeded the page limit in one second; the checkpoint was not advanced.'
        );
      // Retry the same starting point with a smaller window; nothing has been emitted yet.
      return {
        events: [],
        updatedState: { account, from, retryUntil: from + Math.floor((until - from) / 2) }
      };
    }
  })
  .routingMatchers(async ctx => [{ subdomain: ctx.auth.subdomain?.toLowerCase() ?? '' }])
  .build();

export const kommoTriggers = eventSchema.shape.type.options.map(key => {
  const [name, type, entityType] = families[key];
  return SlateTrigger.create(spec, { key, name })
    .triggerGroup(kommoEvents)
    .input(eventSchema)
    .output(outputSchema)
    .eventAttributes(['entityId', 'entityType', 'accountId'])
    .matches(payload => {
      const event = eventSchema.safeParse(payload);
      return event.success && event.data.type === key && event.data.entity_type === entityType;
    })
    .map(async ({ input }) => ({
      type,
      id: input.id,
      output: {
        eventId: input.id,
        entityId: input.entity_id,
        entityType: input.entity_type,
        accountId: input.account_id,
        createdBy: input.created_by,
        createdAt: new Date(input.created_at * 1000).toISOString(),
        valueBefore: input.value_before,
        valueAfter: input.value_after
      }
    }))
    .build();
});
