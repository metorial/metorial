import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { siteSchema } from '../auth';
import { createClient } from '../lib/helpers';
import { spec } from '../spec';

const monitorId = z.number().int().positive();
const output = z.object({
  eventId: z.string().min(1).max(256),
  monitorId,
  timestamp: z.iso.datetime({ offset: true }),
  title: z.string().optional(),
  status: z.string().optional(),
  transition: z.string().optional()
});
const event = output.extend({ site: siteSchema });
const selectionSchema = z.object({ monitorId: monitorId.describe('Datadog monitor ID') });
const epoch = z.number().int().nonnegative();
const checkpoint = z.object({
  site: siteSchema,
  monitorId,
  from: epoch,
  active: z
    .object({
      to: epoch,
      cursor: z.string().min(1).max(2048),
      pages: z.number().int().positive()
    })
    .optional()
});
const page = z.object({
  data: z
    .array(
      z.object({
        id: output.shape.eventId,
        type: z.literal('event'),
        attributes: z.object({
          timestamp: output.shape.timestamp,
          status: z.string().optional(),
          attributes: z.object({
            title: z.string().optional(),
            monitor: z.object({
              id: z.union([monitorId, z.string().regex(/^[1-9]\d*$/)]),
              transition: z.object({ transition_type: z.string() }).optional()
            })
          })
        })
      })
    )
    .max(100),
  links: z.object({ next: z.string().nullable().optional() }).optional(),
  meta: z
    .object({
      status: z.string().optional(),
      warnings: z.array(z.unknown()).optional(),
      page: z.object({ after: z.string().max(2048).nullish() }).optional()
    })
    .optional()
});
const id = (record: z.infer<typeof event>) =>
  `${record.site}:${record.monitorId}:${record.eventId}`;
const getSite = (authSite: unknown, configSite: unknown) =>
  parseWithServiceError(
    siteSchema,
    authSite ?? configSite ?? 'datadoghq.com',
    'Invalid Datadog site.'
  );

export const monitorEvents = triggerGroup(spec, {
  key: 'monitor_events',
  name: 'Monitor Events',
  description: 'Watch records written to the Datadog Events Explorer for a selected monitor.',
  eventSchema: event,
  selectionSchema
})
  .routingMatchers(async ctx => [{ site: getSite(ctx.auth.site, ctx.config.site) }])
  .polling({
    intervalSeconds: 900,
    async pollEvents(ctx) {
      const { monitorId } = parseWithServiceError(
        selectionSchema,
        ctx.input.selection,
        'Invalid Datadog monitor selection.'
      );
      const site = getSite(ctx.auth.site, ctx.config.site);
      const client = createClient({ ...ctx.auth, site }, {});
      const saved =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              checkpoint,
              ctx.input.state,
              'Invalid Datadog event checkpoint.'
            );
      if (saved && (saved.site !== site || saved.monitorId !== monitorId)) {
        throw createApiServiceError(
          'The Datadog event checkpoint belongs to a different monitor or site.'
        );
      }
      if ((await client.getMonitor(monitorId)).id !== monitorId) {
        throw createApiServiceError(
          'Datadog returned a different monitor than the one selected.'
        );
      }
      const now = Date.now();
      if (!saved) return { events: [], updatedState: { from: now, site, monitorId } };
      // Closed, nonoverlapping millisecond windows with a short indexing delay.
      const to = saved.active?.to ?? Math.min(now - 120_000, saved.from + 3_600_000 - 1);
      if (to < saved.from) return { events: [] };
      const events = new Map<
        string,
        { payload: z.infer<typeof event>; idempotencyKey: string }
      >();
      let cursor = saved.active?.cursor;
      let pages = saved.active?.pages ?? 0;
      for (let count = 0; count < 3; count++) {
        const result = parseWithServiceError(
          page,
          await client.searchMonitorEvents({
            monitorId,
            from: Math.max(0, saved.from - 1),
            to: to + 1,
            cursor
          }),
          'Invalid Datadog event search response.'
        );
        if (
          result.meta?.warnings?.length ||
          (result.meta?.status && result.meta.status !== 'done')
        ) {
          throw createApiServiceError('Datadog did not return a complete event page.');
        }
        for (const record of result.data) {
          const attrs = record.attributes;
          const monitor = attrs.attributes.monitor;
          const timestamp = Date.parse(attrs.timestamp);
          if (
            Number(monitor.id) !== monitorId ||
            timestamp < saved.from - 1 ||
            timestamp > to + 1
          ) {
            throw createApiServiceError(
              'Datadog returned an event outside the requested monitor or window.'
            );
          }
          if (timestamp < saved.from || timestamp > to) continue;
          const payload = {
            site,
            monitorId,
            eventId: record.id,
            timestamp: attrs.timestamp,
            title: attrs.attributes.title?.slice(0, 1000),
            status: attrs.status,
            transition: monitor.transition?.transition_type
          };
          const key = id(payload);
          events.set(key, { payload, idempotencyKey: key });
        }
        const next = result.meta?.page?.after;
        if (!next) {
          if (result.links?.next)
            throw createApiServiceError('Datadog did not return the next event cursor.');
          return {
            events: [...events.values()],
            updatedState: { site, monitorId, from: to + 1 }
          };
        }
        if (cursor === next || ++pages >= 100) {
          throw createApiServiceError(
            'Datadog event pagination could not be completed safely.'
          );
        }
        cursor = next;
      }
      return {
        events: [...events.values()],
        updatedState: { ...saved, active: { to, cursor, pages } }
      };
    }
  })
  .build();

export const monitorEventRecorded = SlateTrigger.create(spec, {
  key: 'monitor_event_recorded',
  name: 'Monitor Event Recorded',
  description: 'Fires when an Events Explorer record is available for the selected monitor.'
})
  .triggerGroup(monitorEvents)
  .input(event)
  .output(output)
  .eventAttributes(['monitorId', 'status', 'transition'])
  .matches(value => event.safeParse(value).success)
  .map(async ({ input }) => ({
    type: 'monitor.event_recorded',
    id: id(input),
    output: output.parse(input)
  }))
  .build();
