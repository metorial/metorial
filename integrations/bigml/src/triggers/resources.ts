import { parseWithServiceError, SlateTrigger, seenEntryKey, triggerGroup } from 'slates';
import { z } from 'zod';
import { createClient } from '../lib/helpers';
import { spec } from '../spec';

const types = [
  'model',
  'ensemble',
  'logisticregression',
  'linearregression',
  'deepnet',
  'timeseries',
  'cluster',
  'anomaly',
  'optiml',
  'evaluation',
  'batchprediction',
  'execution'
] as const;
const lookback = 3 * 24 * 60 * 60_000;
const maxPages = 10;
const rowSchema = z.object({
  resource: z.string().min(1),
  name: z.string().nullish(),
  created: z.string(),
  status: z.object({ code: z.number(), message: z.string().nullish() })
});
const eventSchema = z.object({
  resourceId: z.string(),
  resourceType: z.string(),
  name: z.string().nullable(),
  status: z.enum(['finished', 'faulty']),
  statusMessage: z.string().nullable(),
  createdAt: z.string()
});
const stateSchema = z.object({ seen: z.array(z.tuple([z.string(), z.number()])) });
// BigML timestamps are UTC without a zone designator.
const toMillis = (value: string) =>
  Date.parse(/Z|[+-]\d\d:?\d\d$/.test(value) ? value : `${value}Z`);

export const resourceEvents = triggerGroup(spec, {
  key: 'resource_events',
  name: 'Resource Events',
  eventSchema
})
  .routingMatchers(async ctx => [{ connection: seenEntryKey(ctx.auth.token) }])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const state =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'The saved BigML resource checkpoint is invalid.'
            );
      const cutoff = Date.now() - lookback;
      const client = createClient(ctx);
      const previous = new Map(state?.seen);
      const seen = new Map<string, number>(state?.seen.filter(([, at]) => at >= cutoff));
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];

      for (const type of types) {
        let done = false;
        for (let page = 0; page < maxPages && !done; page++) {
          const result = await client.listResources(type, {
            limit: 200,
            offset: page * 200,
            orderBy: '-created',
            filters: { created__gt: new Date(cutoff).toISOString().replace('Z', '') }
          });
          for (const object of result.objects) {
            const row = rowSchema.safeParse(object);
            if (!row.success) continue;
            const { resource, created, status } = row.data;
            if ((status.code !== 5 && status.code !== -1) || previous.has(resource)) continue;
            if (seen.has(resource)) continue;
            seen.set(resource, toMillis(created));
            if (state)
              events.push({
                idempotencyKey: `bigml:${resource}`,
                payload: {
                  resourceId: resource,
                  resourceType: type,
                  name: row.data.name ?? null,
                  status: status.code === 5 ? 'finished' : 'faulty',
                  statusMessage: status.message ?? null,
                  createdAt: created
                }
              });
          }
          done = !result.meta.next || result.objects.length === 0;
        }
        // Newest first, so the unread rest is the oldest. Failing would block every type.
        if (!done) ctx.warn(`bigml_${type}_poll_page_limit`);
      }
      return { events, updatedState: { seen: [...seen] } };
    }
  })
  .build();

export const resourceCompleted = SlateTrigger.create(spec, {
  key: 'resource_completed',
  name: 'Resource Completed',
  description:
    'Runs when a model, evaluation, batch prediction, OptiML, or WhizzML execution finishes or fails.'
})
  .triggerGroup(resourceEvents)
  .input(eventSchema)
  .output(eventSchema)
  .eventAttributes(['resourceId', 'resourceType', 'status'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: `resource.${input.status}`,
    id: input.resourceId,
    output: input
  }))
  .build();
