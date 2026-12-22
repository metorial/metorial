import { SlateTrigger, triggerGroup } from 'slates';
import { z } from 'zod';
import { ElevenLabsClient } from '../lib/client';
import { spec } from '../spec';

let PAGE_SIZE = 200;
let MAX_PAGES = 5;
let BASELINE_OVERLAP_MS = 24 * 60 * 60 * 1000;

let eventSchema = z.looseObject({
  dubbing_id: z.string(),
  status: z.string(),
  name: z.string().nullish(),
  source_language: z.string().nullish(),
  target_languages: z.array(z.string()).nullish(),
  created_at: z.string().nullish(),
  error: z.string().nullish()
});

let stateSchema = z.object({ since: z.number(), seen: z.array(z.string()) });

export let dubbingEvents = triggerGroup(spec, {
  key: 'dubbing_events',
  name: 'Dubbing Events',
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      let client = new ElevenLabsClient(ctx.auth.token);
      let previous = stateSchema.safeParse(ctx.input.state);
      let finished: z.infer<typeof eventSchema>[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < MAX_PAGES; page++) {
        let result = await client.listDubbings({ pageSize: PAGE_SIZE, cursor });
        for (let entry of result.dubs) {
          let dub = eventSchema.safeParse(entry);
          if (dub.success && ['dubbed', 'failed'].includes(dub.data.status)) {
            finished.push(dub.data);
          }
        }
        cursor = result.nextCursor;
        if (!cursor) break;
      }
      if (cursor) ctx.warn('elevenlabs_dubbing_page_limit_reached');

      let since = previous.success ? previous.data.since : Date.now() - BASELINE_OVERLAP_MS;
      let seen = new Set(previous.success ? previous.data.seen : []);
      let fresh = previous.success
        ? finished.filter(dub => {
            let createdAt = Date.parse(dub.created_at ?? '');
            return !seen.has(dub.dubbing_id) && !(createdAt < since);
          })
        : [];

      return {
        events: fresh.reverse().map(dub => ({
          payload: dub,
          idempotencyKey: `${dub.dubbing_id}:${dub.status}`
        })),
        updatedState: { since, seen: finished.map(dub => dub.dubbing_id) }
      };
    }
  })
  // Polled events belong to the polling connection.
  .routingMatchers(async () => [])
  .build();

export let dubbingFinished = SlateTrigger.create(spec, {
  key: 'dubbing_finished',
  name: 'Dubbing Finished',
  description: 'Fires when a dubbing project completes or fails.'
})
  .triggerGroup(dubbingEvents)
  .input(eventSchema)
  .output(
    z.object({
      dubbingId: z.string(),
      name: z.string().nullable(),
      status: z.string().describe('dubbed or failed'),
      sourceLanguage: z.string().nullable(),
      targetLanguages: z.array(z.string()),
      createdAt: z.string().nullable(),
      error: z.string().nullable()
    })
  )
  .matches(() => true)
  .map(async ({ input }) => ({
    type: `dubbing.${input.status}`,
    id: input.dubbing_id,
    output: {
      dubbingId: input.dubbing_id,
      name: input.name ?? null,
      status: input.status,
      sourceLanguage: input.source_language ?? null,
      targetLanguages: input.target_languages ?? [],
      createdAt: input.created_at ?? null,
      error: input.error || null
    }
  }))
  .build();
