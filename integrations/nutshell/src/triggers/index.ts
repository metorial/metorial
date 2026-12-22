import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { NutshellClient } from '../lib/client';
import { spec } from '../spec';

const seconds = z.number().int().nonnegative();
const eventSchema = z.object({
  id: z.string().min(1),
  createdTime: seconds,
  payloadType: z.string().min(1),
  action: z.string().min(1),
  changes: z.array(z.unknown()).optional(),
  links: z
    .object({ actor: z.string().nullish(), payloads: z.array(z.string()).optional() })
    .optional()
});
const feedSchema = z.object({
  meta: z
    .object({ instanceId: z.string().min(1).optional(), next: z.string().nullish() })
    .optional(),
  events: z.array(eventSchema)
});
const stateSchema = z.object({
  instanceId: z.string().min(1),
  since: seconds,
  continuation: z.object({ before: seconds, next: z.string() }).optional()
});
const pageUrl = 'https://app.nutshell.com/rest/events';
const families = [
  { resource: 'leads', key: 'lead_created', name: 'Lead Created' },
  { resource: 'contacts', key: 'contact_created', name: 'Contact Created' },
  { resource: 'accounts', key: 'company_created', name: 'Company Created' }
] as const;
const pageParams = (link: string) => {
  try {
    const url = new URL(link, pageUrl);
    if (
      url.origin === 'https://app.nutshell.com' &&
      url.pathname === '/rest/events' &&
      !url.username &&
      !url.password &&
      !url.hash &&
      url.search
    )
      return url.searchParams;
  } catch {
    // Report provider pagination failures in the same form as other invalid links.
  }
  throw createApiServiceError('Nutshell returned an invalid events continuation URL.');
};

export const activityEvents = triggerGroup(spec, {
  key: 'crm_events',
  name: 'CRM Events',
  description: 'Watch new leads, contacts and companies in the Nutshell timeline.',
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const saved =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'Invalid Nutshell event checkpoint.'
            );
      const client = new NutshellClient(ctx.auth);
      const { id: instanceId } = await client.instanceData();
      if (saved && saved.instanceId !== instanceId)
        throw createApiServiceError(
          'The Nutshell event checkpoint belongs to a different account.'
        );
      const now = Math.floor(Date.now() / 1000);
      if (!saved) {
        const feed = parseWithServiceError(
          feedSchema,
          await client.listTimelineEvents(new URLSearchParams({ limit: '1' })),
          'Nutshell returned an invalid event feed.'
        );
        if (feed.meta?.instanceId && feed.meta.instanceId !== instanceId)
          throw createApiServiceError(
            'Nutshell returned an event feed for a different account.'
          );
        return { events: [], updatedState: { instanceId, since: now - 1 } };
      }

      // Exclusive integer-second bounds. Freeze the window while following provider pages.
      const before = saved.continuation?.before ?? Math.min(now - 60, saved.since + 3601);
      if (before <= saved.since + 1) return { events: [] };
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      let params = saved.continuation
        ? pageParams(saved.continuation.next)
        : new URLSearchParams();
      const seen = new Set<string>();
      const delivered = new Set<string>();
      for (let page = 0; page < 8; page++) {
        params.set('since_time', String(saved.since));
        params.set('max_time', String(before));
        params.set('limit', '100');
        params.delete('filters[payload][]');
        for (const { resource } of families) params.append('filters[payload][]', resource);
        params.sort();
        const token = params.toString();
        if (seen.has(token))
          throw createApiServiceError('Nutshell event pagination did not advance.');
        seen.add(token);
        const feed = parseWithServiceError(
          feedSchema,
          await client.listTimelineEvents(params),
          'Nutshell returned an invalid event feed.'
        );
        if (feed.meta?.instanceId && feed.meta.instanceId !== instanceId)
          throw createApiServiceError(
            'Nutshell returned an event feed for a different account.'
          );
        for (const entry of feed.events) {
          if (
            entry.createdTime <= saved.since ||
            entry.createdTime >= before ||
            entry.action !== 'create' ||
            !families.some(f => f.resource === entry.payloadType) ||
            delivered.has(entry.id)
          )
            continue;
          delivered.add(entry.id);
          events.push({ payload: entry, idempotencyKey: entry.id });
        }
        if (!feed.meta?.next)
          return { events, updatedState: { instanceId: saved.instanceId, since: before - 1 } };
        params = pageParams(feed.meta.next);
        if (page === 7)
          return {
            events,
            updatedState: { ...saved, continuation: { before, next: `${pageUrl}?${params}` } }
          };
      }
      throw createApiServiceError('Nutshell event pagination did not complete.');
    }
  })
  .routingMatchers(async ctx => {
    const { id: instanceId } = await new NutshellClient(ctx.auth).instanceData();
    return [{ instanceId }];
  })
  .build();

const outputSchema = z.object({
  eventId: eventSchema.shape.id,
  createdTime: seconds,
  entityType: z.string(),
  entityIds: z.array(z.string()),
  actorId: z.string().nullable()
});
export const crmTriggers = families.map(({ resource, key, name }) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(activityEvents)
    .input(eventSchema)
    .output(outputSchema)
    .eventAttributes(['entityType', 'entityIds', 'actorId'])
    .matches(payload => {
      const event = eventSchema.safeParse(payload);
      return (
        event.success && event.data.action === 'create' && event.data.payloadType === resource
      );
    })
    .map(async ({ input }) => ({
      id: input.id,
      type: `${resource}.created`,
      output: {
        eventId: input.id,
        createdTime: input.createdTime,
        entityType: resource,
        entityIds: input.links?.payloads ?? [],
        actorId: input.links?.actor ?? null
      }
    }))
    .build()
);
