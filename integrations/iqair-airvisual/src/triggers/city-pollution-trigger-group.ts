import { createHash } from 'node:crypto';
import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const name = z.string().trim().min(1).max(200);
const selectionSchema = z.object({
  country: name.describe('Country name from List Locations.'),
  state: name.describe('State or region name from List Locations.'),
  city: name.describe('City name from List Locations.')
});
const instant = z.iso.datetime({ offset: true });
const latitude = z.number().min(-90).max(90);
const longitude = z.number().min(-180).max(180);
const pollutionSchema = z.object({
  ts: instant,
  aqius: z.number().nonnegative(),
  aqicn: z.number().nonnegative(),
  mainus: z.string().nullish(),
  maincn: z.string().nullish()
});
const snapshotSchema = selectionSchema.extend({
  location: z.object({ coordinates: z.tuple([longitude, latitude]) }),
  current: z.object({ pollution: pollutionSchema.nullish() }).nullish()
});
const outputSchema = selectionSchema.extend({
  observedAt: instant,
  latitude,
  longitude,
  aqiUs: pollutionSchema.shape.aqius,
  aqiChina: pollutionSchema.shape.aqicn,
  mainPollutantUs: z.string().nullable(),
  mainPollutantChina: z.string().nullable()
});
const stateSchema = z.object({
  version: z.literal(1),
  source: z.string(),
  after: z.number().int().nonnegative()
});
const eventId = (row: z.infer<typeof outputSchema>) =>
  JSON.stringify([row.country, row.state, row.city, row.observedAt]);

export const cityPollution = triggerGroup(spec, {
  key: 'city_pollution',
  name: 'City Air Quality',
  eventSchema: outputSchema,
  selectionSchema
})
  .routingMatchers(async ({ auth }) => [
    { credentialId: createHash('sha256').update(auth.token).digest('hex') }
  ])
  .polling({
    intervalSeconds: 1800,
    pollEvents: async ctx => {
      const { country, state, city } = parseWithServiceError(
        selectionSchema,
        ctx.input.selection,
        'Choose a country, state and city from List Locations.'
      );
      const source = JSON.stringify([country, state, city]);
      const saved =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'Invalid IQAir city pollution checkpoint.'
            );
      if (saved && saved.source !== source) {
        throw createApiServiceError('The IQAir checkpoint is for a different city.');
      }
      const now = Date.now();
      const snapshot = parseWithServiceError(
        snapshotSchema,
        await new Client(ctx.auth).getCityPollutionSnapshot(country, state, city),
        'IQAir returned an invalid city pollution response.'
      );
      const pollution = snapshot.current?.pollution;
      const at = pollution ? Date.parse(pollution.ts) : undefined;
      const current = at !== undefined && at <= now ? at : undefined;
      if (!saved)
        return { events: [], updatedState: { version: 1, source, after: current ?? now } };
      if (current === undefined || !pollution || current <= saved.after) return { events: [] };
      const [lon, lat] = snapshot.location.coordinates;
      const payload = {
        country,
        state,
        city,
        observedAt: new Date(current).toISOString(),
        latitude: lat,
        longitude: lon,
        aqiUs: pollution.aqius,
        aqiChina: pollution.aqicn,
        mainPollutantUs: pollution.mainus ?? null,
        mainPollutantChina: pollution.maincn ?? null
      };
      return {
        events: [{ payload, idempotencyKey: eventId(payload) }],
        updatedState: { ...saved, after: current }
      };
    }
  })
  .build();

export const cityAqiPublished = SlateTrigger.create(spec, {
  key: 'city_aqi_published',
  name: 'City AQI Published',
  description: 'Occurs when IQAir publishes a newer air quality reading for the selected city.'
})
  .triggerGroup(cityPollution)
  .input(outputSchema)
  .output(outputSchema)
  .eventAttributes(['country', 'state', 'city'])
  .matches(payload => outputSchema.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: 'city.aqi_published',
    id: eventId(input),
    output: input
  }))
  .build();
