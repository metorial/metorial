import { parseWithServiceError, SlateTrigger, seenEntryKey, triggerGroup } from 'slates';
import { z } from 'zod';
import { IngestClient } from '../lib/client';
import { spec } from '../spec';

const outputSchema = z.object({
  sourceId: z.string().describe('Source ID'),
  status: z.enum(['ready', 'failed']).describe('Final ingestion status'),
  inputUrl: z.string().optional().describe('Original URL for fetched sources'),
  sourceUrl: z.string().optional().describe('Hosted source file URL'),
  width: z.number().optional().describe('Width in pixels'),
  height: z.number().optional().describe('Height in pixels'),
  duration: z.number().optional().describe('Duration in seconds'),
  createdAt: z.string().optional().describe('Creation time'),
  updatedAt: z.string().optional().describe('Last update time')
});
const rowSchema = z.looseObject({
  id: z.string().min(1),
  attributes: z.looseObject({
    status: z.string().nullish(),
    input: z.string().nullish(),
    source: z.string().nullish(),
    width: z.number().nullish(),
    height: z.number().nullish(),
    duration: z.number().nullish(),
    created: z.string().nullish(),
    updated: z.string().nullish()
  })
});
const stateSchema = z.object({ start: z.number(), seen: z.array(z.string()) });

export let sourceEvents = triggerGroup(spec, {
  key: 'source_events',
  name: 'Source Ingestion Events',
  description: 'Detects source files that finish ingesting in your Shotstack account.',
  eventSchema: outputSchema
})
  .routingMatchers(async ctx => [
    { connection: seenEntryKey(ctx.auth.token), environment: ctx.config.environment }
  ])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      let state =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'The saved Shotstack source checkpoint is invalid.'
            );
      let start = state?.start ?? Date.now();
      let client = new IngestClient(ctx.auth.token, ctx.config.environment);
      let body = await client.listSources();
      let known = new Set(state?.seen);
      let seen: string[] = [];
      let events: { payload: z.infer<typeof outputSchema>; idempotencyKey: string }[] = [];
      for (let item of body.data as unknown[]) {
        let row = rowSchema.safeParse(item);
        if (!row.success) continue;
        let { id, attributes } = row.data;
        let { status } = attributes;
        if (status !== 'ready' && status !== 'failed') continue;
        let key = `${id}:${status}`;
        seen.push(key);
        let finishedAt = Date.parse(attributes.updated ?? attributes.created ?? '');
        if (!state || known.has(key) || finishedAt < start) continue;
        events.push({
          idempotencyKey: key,
          payload: {
            sourceId: id,
            status,
            inputUrl: attributes.input ?? undefined,
            sourceUrl: attributes.source ?? undefined,
            width: attributes.width ?? undefined,
            height: attributes.height ?? undefined,
            duration: attributes.duration ?? undefined,
            createdAt: attributes.created ?? undefined,
            updatedAt: attributes.updated ?? undefined
          }
        });
      }
      return { events, updatedState: { start, seen } };
    }
  })
  .build();

export let sourceFinished = SlateTrigger.create(spec, {
  key: 'source_finished',
  name: 'Source Ingestion Finished',
  description: 'Fires when an ingested or uploaded source file becomes ready or fails.'
})
  .triggerGroup(sourceEvents)
  .input(outputSchema)
  .output(outputSchema)
  .eventAttributes(['sourceId', 'status'])
  .matches(payload => outputSchema.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: `source.${input.status}`,
    id: `${input.sourceId}:${input.status}`,
    output: input
  }))
  .build();
