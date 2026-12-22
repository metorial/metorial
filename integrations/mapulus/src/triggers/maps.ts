import { createHash } from 'node:crypto';
import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { spec } from '../spec';

const maxMaps = 2000;
const overlapMs = 60 * 60 * 1000;
const count = z.number().int().nonnegative();
const mapId = z.string().uuid();
const dateTime = z.string().datetime({ offset: true });

// https://developer.mapulus.com/v1/openapi.json — GET /v1/studio/maps.
const pageSchema = z.object({
  object: z.literal('list'),
  data: z
    .array(z.object({ object: z.literal('map'), id: mapId, created_at: dateTime }))
    .max(maxMaps),
  pages: z.object({
    current_page: count.positive(),
    total_pages: count,
    next_page: count.positive().nullish(),
    prev_page: count.positive().nullish()
  }),
  total_count: count
});
const eventSchema = z.object({ mapId, createdAt: dateTime });
const checkpointSchema = z.object({
  connection: z.string().length(64),
  baseline: count,
  scannedThrough: count,
  emitted: z.array(eventSchema).max(maxMaps)
});
const binding = (token: string) => createHash('sha256').update(token).digest('hex');
const eventId = (id: string) => `map.created:${id}`;

async function listMapEventPage(token: string) {
  if (!token.trim()) {
    throw createApiServiceError('Reconnect with a Mapulus API key that can read maps.');
  }
  const readFailure = 'Could not read the Mapulus map list.';
  let response: Response;
  try {
    // The Axios transport traces raw bodies before parsing. Keep provider bodies out of traces.
    response = await fetch('https://api.mapulus.com/v1/studio/maps', {
      method: 'GET',
      headers: { Accept: 'application/json', Authorization: `Bearer ${token}` },
      redirect: 'error',
      signal: AbortSignal.timeout(5000)
    });
  } catch {
    throw createApiServiceError(readFailure, { reason: 'mapulus_map_list_failed' });
  }
  if (response.status !== 200) {
    await response.body?.cancel().catch(() => undefined);
    throw createApiServiceError(
      response.status === 401 || response.status === 403
        ? 'Mapulus denied map access. Reconnect with an API key that can read maps.'
        : readFailure,
      { reason: 'mapulus_map_list_failed', upstreamStatus: response.status }
    );
  }

  return parseWithServiceError(
    pageSchema,
    await response.json().catch(() => undefined),
    'Mapulus returned an invalid or incomplete map listing.'
  );
}

export const maps = triggerGroup(spec, {
  key: 'maps',
  name: 'Maps',
  description: 'Watch for new maps in a Mapulus account whose maps fit on one list page.',
  eventSchema
})
  .routingMatchers(async ctx => [{ connection: binding(ctx.auth.token) }])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const connection = binding(ctx.auth.token);
      const saved =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              checkpointSchema,
              ctx.input.state,
              'Invalid Mapulus map checkpoint.'
            );
      const state = saved?.connection === connection ? saved : null;
      const now = Date.now();
      if (state && now <= state.scannedThrough) return { events: [] };
      const result = await listMapEventPage(ctx.auth.token);
      const { current_page, total_pages, next_page, prev_page } = result.pages;
      if (total_pages > 1 || next_page != null) {
        throw createApiServiceError(
          'Mapulus map polling requires all maps to fit on one page.'
        );
      }
      if (result.total_count > maxMaps) {
        throw createApiServiceError(`Mapulus map polling supports at most ${maxMaps} maps.`);
      }
      if (
        current_page !== 1 ||
        prev_page != null ||
        (total_pages === 0 && result.total_count !== 0) ||
        result.data.length !== result.total_count
      ) {
        throw createApiServiceError('Mapulus did not return a complete map listing.');
      }
      const records = new Map<string, z.infer<typeof eventSchema>>();
      for (const map of result.data) {
        const key = map.id.toLowerCase();
        if (records.has(key)) {
          throw createApiServiceError('Mapulus returned duplicate maps in its map listing.');
        }
        records.set(key, { mapId: map.id, createdAt: map.created_at });
      }

      const baseline = state?.baseline ?? now;
      const lower = Math.max(baseline, (state?.scannedThrough ?? now) - overlapMs);
      const emitted = new Map(state?.emitted.map(map => [map.mapId.toLowerCase(), map]));
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      for (const [key, payload] of records) {
        const created = Date.parse(payload.createdAt);
        if (created <= lower || created > now || emitted.has(key)) continue;
        events.push({ payload, idempotencyKey: eventId(payload.mapId) });
        emitted.set(key, payload);
      }
      const retained = [...emitted.values()].filter(
        map => Date.parse(map.createdAt) > Math.max(baseline, now - overlapMs)
      );
      if (retained.length > maxMaps) {
        throw createApiServiceError(
          `Mapulus map polling supports at most ${maxMaps} recently created maps per checkpoint.`
        );
      }
      return {
        events,
        updatedState: { connection, baseline, scannedThrough: now, emitted: retained }
      };
    }
  })
  .build();

export const mapCreated = SlateTrigger.create(spec, {
  key: 'map_created',
  name: 'Map Created'
})
  .triggerGroup(maps)
  .input(eventSchema)
  .output(eventSchema)
  .eventAttributes(['mapId'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input }) => ({ type: 'map.created', id: eventId(input.mapId), output: input }))
  .build();
