import { SlateTrigger, triggerGroup } from 'slates';
import { z } from 'zod';
import { AtlasClient } from '../lib/client';
import { mongodbServiceError } from '../lib/errors';
import { spec } from '../spec';

const pageSize = 100;
const lagMs = 15 * 60_000;
const windowMs = 60 * 60_000;
const pageBudget = 4;
const atlasId = z.string().regex(/^[a-f0-9]{24}$/);
const selectionSchema = z.object({
  projectId: atlasId.describe('Atlas project ID. Use List Projects to find it.')
});
const lifecycle = z.enum(['CLUSTER_CREATED', 'CLUSTER_READY', 'CLUSTER_DELETED']);
const outputSchema = selectionSchema.extend({
  atlasEventId: atlasId,
  eventType: lifecycle,
  createdAt: z.string().datetime(),
  clusterName: z.string().optional()
});
const eventSchema = outputSchema.extend({ eventId: z.string() });
const millis = z
  .number()
  .int()
  .min(0)
  .max(8_640_000_000_000_000 - 1);
const stateSchema = selectionSchema
  .extend({ fromMs: millis, untilHintMs: millis.optional() })
  .refine(({ fromMs, untilHintMs }) => untilHintMs == null || untilHintMs > fromMs);
const pageSchema = z.object({
  links: z.array(z.object({ rel: z.string() })).optional(),
  results: z
    .array(
      z.object({
        id: atlasId,
        groupId: atlasId.optional(),
        created: z.string().datetime(),
        eventTypeName: z.string(),
        // Atlas only returns event-specific fields when applicable.
        clusterName: z.string().nullish()
      })
    )
    .max(pageSize)
});

export const clusterActivity = triggerGroup(spec, {
  key: 'cluster_activity',
  name: 'Atlas Cluster Activity',
  description: 'Watch recorded cluster lifecycle events for one Atlas project.',
  selectionSchema,
  eventSchema
})
  .routingMatchers(async ({ config }) =>
    atlasId.safeParse(config.projectId).success ? [{ projectId: config.projectId }] : []
  )
  .polling({
    intervalSeconds: 900,
    pollEvents: async ({ auth, input }) => {
      const selected = selectionSchema.safeParse(input.selection);
      if (!selected.success) throw mongodbServiceError('Select an Atlas project to watch.');
      const { projectId } = selected.data;
      const now = Date.now();
      if (input.state == null) {
        return { events: [], updatedState: { projectId, fromMs: now } };
      }
      const saved = stateSchema.safeParse(input.state);
      if (!saved.success || saved.data.projectId !== projectId) {
        throw mongodbServiceError('Invalid checkpoint for the selected Atlas project.');
      }
      const { fromMs, untilHintMs } = saved.data;
      let untilMs = Math.min(now - lagMs, untilHintMs ?? fromMs + windowMs);
      if (untilMs <= fromMs) return { events: [] };
      const client = new AtlasClient(auth);
      for (let attempt = 0; attempt < pageBudget; attempt++) {
        // A complete first page avoids relying on undocumented sorting or tie
        // order. If full, split the window and leave its suffix for later polls.
        const page = pageSchema.safeParse(
          await client.listProjectEvents(
            projectId,
            {
              eventType: lifecycle.options,
              minDate: new Date(fromMs - 1).toISOString(),
              // Atlas examples print created to the second, so read the whole last second.
              // The exact window is applied below.
              maxDate: new Date(untilMs + 999).toISOString(),
              itemsPerPage: pageSize,
              pageNum: 1
            },
            true
          )
        );
        if (
          !page.success ||
          page.data.results.some(event => event.groupId && event.groupId !== projectId)
        ) {
          throw mongodbServiceError(
            'Invalid activity feed response for the selected project.'
          );
        }
        const { results, links } = page.data;
        // Atlas documents totalCount as an estimate, so only the page itself shows
        // whether more records remain.
        if (results.length >= pageSize || links?.some(link => link.rel === 'next')) {
          if (untilMs - fromMs <= 1) {
            throw mongodbServiceError('Atlas activity exceeded the smallest poll window.');
          }
          untilMs = fromMs + Math.floor((untilMs - fromMs) / 2);
          continue;
        }
        const seen = new Set<string>();
        const events = results
          .sort(
            (a, b) => Date.parse(a.created) - Date.parse(b.created) || a.id.localeCompare(b.id)
          )
          .flatMap(event => {
            const created = Date.parse(event.created);
            const kind = lifecycle.safeParse(event.eventTypeName);
            if (
              created < fromMs ||
              created >= untilMs ||
              !kind.success ||
              seen.has(event.id)
            ) {
              return [];
            }
            seen.add(event.id);
            const eventId = `${projectId}:${event.id}`;
            return [
              {
                idempotencyKey: eventId,
                payload: {
                  eventId,
                  projectId,
                  atlasEventId: event.id,
                  eventType: kind.data,
                  createdAt: event.created,
                  clusterName: event.clusterName ?? undefined
                }
              }
            ];
          });
        return { events, updatedState: { projectId, fromMs: untilMs } };
      }
      return { events: [], updatedState: { projectId, fromMs, untilHintMs: untilMs } };
    }
  })
  .build();

export const clusterLifecycleRecorded = SlateTrigger.create(spec, {
  key: 'cluster_lifecycle_recorded',
  name: 'Atlas Cluster Lifecycle Recorded',
  description: 'Fires when Atlas records a cluster creation, readiness, or deletion.'
})
  .triggerGroup(clusterActivity)
  .input(eventSchema)
  .output(outputSchema)
  .eventAttributes(['projectId', 'atlasEventId', 'eventType', 'clusterName'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input: { eventId, ...output } }) => ({
    type: `cluster.${output.eventType.slice('CLUSTER_'.length).toLowerCase()}`,
    id: eventId,
    output
  }))
  .build();
