import { parseWithServiceError, SlateTrigger, seenEntryKey, triggerGroup } from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const outputSchema = z.object({
  extractionId: z.string().describe('Extraction ID for get_extraction_data')
});
const stateSchema = z.object({ seen: z.array(z.string()) });

export let extractionEvents = triggerGroup(spec, {
  key: 'extraction_events',
  name: 'Extraction Events',
  eventSchema: outputSchema
})
  .routingMatchers(async ctx => [{ connection: seenEntryKey(ctx.auth.token) }])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      let state =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'The saved Typless extraction checkpoint is invalid.'
            );
      let ids = (await new Client(ctx.auth).listPendingExtractions({})).extraction_ids;
      let seen = new Set(state?.seen);
      return {
        events: state
          ? [...new Set(ids)]
              .filter(id => !seen.has(seenEntryKey(id)))
              .map(id => ({ idempotencyKey: id, payload: { extractionId: id } }))
          : [],
        updatedState: { seen: ids.map(seenEntryKey) }
      };
    }
  })
  .build();

export let extractionFinished = SlateTrigger.create(spec, {
  key: 'extraction_finished',
  name: 'Extraction Finished',
  description:
    'Triggers when an asynchronous document extraction finishes, successfully or with an error.'
})
  .triggerGroup(extractionEvents)
  .input(outputSchema)
  .output(outputSchema)
  .matches(payload => outputSchema.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: 'extraction.finished',
    id: input.extractionId,
    output: input
  }))
  .build();
