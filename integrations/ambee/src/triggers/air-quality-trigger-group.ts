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

const standard = z.enum(['EPA', 'IN', 'UK', 'CN', 'CA']);
const selectionSchema = z.object({
  latitude: z.number().min(-90).max(90).describe('Latitude to monitor.'),
  longitude: z.number().min(-180).max(180).describe('Longitude to monitor.'),
  aqiStandard: standard.default('EPA').describe('Air quality index standard.')
});
const rowSchema = z.object({
  timestamp: z.iso.datetime({ offset: true }),
  AQI: z.number().nonnegative(),
  aqiInfo: z
    .object({
      category: z.string().optional(),
      pollutant: z.string().optional()
    })
    .nullish(),
  PM25: z.number().nullish(),
  PM10: z.number().nullish(),
  NO2: z.number().nullish(),
  OZONE: z.number().nullish(),
  CO: z.number().nullish(),
  SO2: z.number().nullish()
});
const outputSchema = selectionSchema.extend({
  aqiStandard: standard,
  observedAt: rowSchema.shape.timestamp,
  aqi: rowSchema.shape.AQI,
  category: z.string().nullable(),
  dominantPollutant: z.string().nullable(),
  concentrations: z.object({
    pm25: rowSchema.shape.PM25,
    pm10: rowSchema.shape.PM10,
    no2: rowSchema.shape.NO2,
    ozone: rowSchema.shape.OZONE,
    co: rowSchema.shape.CO,
    so2: rowSchema.shape.SO2
  })
});
const stateSchema = z.object({
  version: z.literal(1),
  source: z.string(),
  after: z.number().int().nonnegative()
});
const eventId = (row: z.infer<typeof outputSchema>) =>
  JSON.stringify([row.latitude, row.longitude, row.aqiStandard, row.observedAt]);

export const airQuality = triggerGroup(spec, {
  key: 'air_quality',
  name: 'Air Quality Readings',
  eventSchema: outputSchema,
  selectionSchema
})
  .routingMatchers(async ({ auth }) => [
    { credentialId: createHash('sha256').update(auth.token).digest('hex') }
  ])
  .polling({
    intervalSeconds: 1800,
    pollEvents: async ctx => {
      const { latitude, longitude, aqiStandard } = parseWithServiceError(
        selectionSchema,
        ctx.input.selection,
        'Choose coordinates and an air quality index standard.'
      );
      const source = JSON.stringify([latitude, longitude, aqiStandard]);
      const saved =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'Invalid Ambee air quality checkpoint.'
            );
      if (saved && saved.source !== source) {
        throw createApiServiceError(
          'The Ambee air quality checkpoint is for a different point or index standard.'
        );
      }
      const now = Date.now();
      const api = new Client({ token: ctx.auth.token, language: ctx.config.language });
      const { data } = parseWithServiceError(
        z.object({ message: z.literal('success'), data: z.array(rowSchema) }),
        await api.queryEnvironment(
          'aq',
          'latest',
          48,
          { lat: latitude, lng: longitude, aqiStandard },
          { requireComplete: true }
        ),
        'Ambee returned an invalid latest air quality response.'
      );
      let after = saved?.after ?? 0;
      const events: { payload: z.infer<typeof outputSchema>; idempotencyKey: string }[] = [];
      for (const row of data.sort(
        (a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp)
      )) {
        const time = Date.parse(row.timestamp);
        if (time <= after || time > now) continue;
        after = time;
        if (!saved) continue;
        const payload = {
          latitude,
          longitude,
          aqiStandard,
          observedAt: new Date(time).toISOString(),
          aqi: row.AQI,
          category: row.aqiInfo?.category ?? null,
          dominantPollutant: row.aqiInfo?.pollutant ?? null,
          concentrations: {
            pm25: row.PM25,
            pm10: row.PM10,
            no2: row.NO2,
            ozone: row.OZONE,
            co: row.CO,
            so2: row.SO2
          }
        };
        events.push({ payload, idempotencyKey: eventId(payload) });
      }
      return { events, updatedState: { version: 1, source, after: after || now } };
    }
  })
  .build();

export const airQualityReadingPublished = SlateTrigger.create(spec, {
  key: 'air_quality_reading_published',
  name: 'Air Quality Reading Published',
  description:
    'Occurs when Ambee publishes a newer air quality reading for the selected coordinates.'
})
  .triggerGroup(airQuality)
  .input(outputSchema)
  .output(outputSchema)
  .eventAttributes(['aqiStandard', 'category', 'dominantPollutant'])
  .matches(payload => outputSchema.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: 'air_quality.reading_published',
    id: eventId(input),
    output: input
  }))
  .build();
