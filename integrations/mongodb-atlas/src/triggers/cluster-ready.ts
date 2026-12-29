import { SlateTrigger, triggerGroup } from 'slates';
import { z } from 'zod';
import { atlasServiceError } from '../lib/errors';
import { createClient } from '../lib/helpers';
import { spec } from '../spec';

const atlasId = z.string().regex(/^[a-f0-9]{24}$/);
const selectionSchema = z.object({
  projectId: atlasId.describe('Atlas project ID from List Projects.')
});
const sourceSchema = z.object({
  id: atlasId,
  groupId: atlasId.optional(),
  eventTypeName: z.literal('CLUSTER_READY'),
  clusterName: z.string().nullish(),
  created: z.iso.datetime({ offset: true })
});
const pageSchema = z.object({
  links: z.array(z.object({ rel: z.string() })).optional(),
  results: z.array(sourceSchema).max(100)
});
const time = z.number().int().nonnegative();
const stateSchema = z.object({
  projectId: atlasId,
  from: time,
  scan: z.object({ until: time, page: z.number().int().positive() }).optional()
});
const eventSchema = z.object({
  eventId: atlasId,
  projectId: atlasId,
  eventType: z.literal('CLUSTER_READY'),
  clusterName: z.string().nullable(),
  occurredAt: z.string()
});
const eventId = (e: z.infer<typeof eventSchema>) => `${e.projectId}:${e.eventId}`;
const delay = 5 * 60_000;
const pageSize = 100;

// https://www.mongodb.com/docs/api/doc/atlas-admin-api-v2/operation/operation-listgroupevents
export const atlasClusterEvents = triggerGroup(spec, {
  key: 'cluster_activity',
  name: 'Cluster Activity',
  description: 'Watch cluster readiness in the Atlas project activity feed.',
  eventSchema,
  selectionSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const { projectId } = selectionSchema.parse(ctx.input.selection);
      const client = createClient(ctx.auth);
      const saved = stateSchema.safeParse(ctx.input.state);
      if (ctx.input.state != null && (!saved.success || saved.data.projectId !== projectId)) {
        throw atlasServiceError('The Atlas activity checkpoint does not match the project.');
      }
      if (!saved.success) {
        await client.listProjectEvents(projectId, {
          eventType: ['CLUSTER_READY'],
          itemsPerPage: 1
        });
        return { events: [], updatedState: { projectId, from: Date.now() } };
      }

      const { scan } = saved.data;
      // Atlas reports `created` to the second, so start and end each window on a whole second.
      const from = Math.floor(saved.data.from / 1000) * 1000;
      const until =
        scan?.until ??
        Math.floor(Math.min(Date.now() - delay, from + 86_400_000) / 1000) * 1000;
      if (until <= from) return { events: [] };
      const events = new Map<
        string,
        { payload: z.infer<typeof eventSchema>; idempotencyKey: string }
      >();
      let page = scan?.page ?? 1;
      for (let i = 0; i < 4; i++, page++) {
        const raw = await client.listProjectEvents(projectId, {
          eventType: ['CLUSTER_READY'],
          minDate: new Date(from).toISOString(),
          maxDate: new Date(until).toISOString(),
          itemsPerPage: pageSize,
          pageNum: page
        });
        const result = pageSchema.safeParse(raw);
        if (
          !result.success ||
          result.data.results.some(row => row.groupId && row.groupId !== projectId)
        ) {
          throw atlasServiceError(
            'Atlas returned invalid or mismatched cluster activity records.'
          );
        }
        for (const row of result.data.results) {
          const created = Date.parse(row.created);
          if (created < from || created > until) {
            throw atlasServiceError(
              'Atlas returned cluster activity outside the requested window.'
            );
          }
          if (created === until) continue;
          const payload = {
            eventId: row.id,
            projectId,
            eventType: row.eventTypeName,
            clusterName: row.clusterName ?? null,
            occurredAt: row.created
          };
          const idempotencyKey = eventId(payload);
          events.set(idempotencyKey, { payload, idempotencyKey });
        }
        // Atlas documents totalCount as an estimate (and it may be omitted), so the
        // window ends on a short page without a next link.
        const { results, links } = result.data;
        const hasNext = links?.some(link => link.rel === 'next');
        if (results.length < pageSize && !hasNext) {
          return { events: [...events.values()], updatedState: { projectId, from: until } };
        }
      }
      return {
        events: [...events.values()],
        updatedState: { projectId, from, scan: { until, page } }
      };
    }
  })
  // Poll deliveries are already scoped to the registration's selected project.
  .routingMatchers(async () => [])
  .build();

export const atlasClusterReady = SlateTrigger.create(spec, {
  key: 'cluster_ready',
  name: 'Cluster Ready',
  description: 'Atlas recorded a cluster-ready event in the project activity feed.'
})
  .triggerGroup(atlasClusterEvents)
  .input(eventSchema)
  .output(eventSchema)
  .eventAttributes(['projectId', 'clusterName', 'eventType'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input }) => ({
    id: eventId(input),
    type: 'atlas.cluster.ready',
    output: input
  }))
  .build();
