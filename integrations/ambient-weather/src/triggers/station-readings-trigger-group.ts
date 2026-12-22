import { createHash } from 'node:crypto';
import {
  createApiServiceError,
  parseWithServiceError,
  pruneSeenEntries,
  SlateTrigger,
  seenEntryKey,
  seenEntrySchema,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const selectionSchema = z.object({
  macAddress: z
    .string()
    .regex(/^(?:[0-9a-f]{2}:){5}[0-9a-f]{2}$/i)
    .describe('Station MAC address from List Devices.')
});
const instant = z.iso.datetime({ offset: true });
const epochMillis = z.number().int().nonnegative().max(8_640_000_000_000_000);
// Numeric fields and exact sensor ranges from the Ambient Weather device data reference.
const indexedKeys = <Prefix extends string, Suffix extends string = ''>(
  prefix: Prefix,
  count: number,
  suffix?: Suffix
) =>
  Array.from({ length: count }, (_, index) => `${prefix}${index + 1}${suffix ?? ''}` as const);
const measurementKeys = [
  // Temperature and humidity.
  'tempf',
  'tempinf',
  'humidity',
  'humidityin',
  'feelsLike',
  'feelsLikein',
  'dewPoint',
  'dewPointin',
  ...indexedKeys('temp', 10, 'f'),
  ...indexedKeys('humidity', 10),
  ...indexedKeys('feelsLike', 10),
  ...indexedKeys('dewPoint', 10),
  // Wind, rain, pressure, and sunlight.
  'winddir',
  'windspeedmph',
  'windgustmph',
  'windgustdir',
  'maxdailygust',
  'windspdmph_avg2m',
  'winddir_avg2m',
  'windspdmph_avg10m',
  'winddir_avg10m',
  'hourlyrainin',
  'dailyrainin',
  '24hourrainin',
  'weeklyrainin',
  'monthlyrainin',
  'yearlyrainin',
  'eventrainin',
  'totalrainin',
  'baromrelin',
  'baromabsin',
  'uv',
  'solarradiation',
  // Lightning and air quality.
  'lightning_day',
  'lightning_hour',
  'lightning_time',
  'lightning_distance',
  'pm25',
  'pm25_24h',
  'pm25_in',
  'pm25_in_24h',
  'pm25_in_aqin',
  'pm25_in_24h_aqin',
  'pm10_in_aqin',
  'pm10_in_24h_aqin',
  'aqi_pm25',
  'aqi_pm25_24h',
  'aqi_pm25_in',
  'aqi_pm25_in_24h',
  'aqi_pm25_aqin',
  'aqi_pm25_24h_aqin',
  'aqi_pm10_aqin',
  'aqi_pm10_24h_aqin',
  'co2',
  'co2_in_aqin',
  'co2_in_24h_aqin',
  'pm_in_temp_aqin',
  'pm_in_humidity_aqin',
  // Soil, leaf, leak, relay, and battery sensor channels.
  ...indexedKeys('soiltemp', 10),
  ...indexedKeys('soilhum', 10),
  ...indexedKeys('soiltens', 4),
  ...indexedKeys('leafwetness', 8),
  'gdd',
  'etos',
  'etrs',
  ...indexedKeys('leak', 4),
  ...indexedKeys('relay', 10),
  'battout',
  'battin',
  ...indexedKeys('batt', 10),
  'batt_25',
  'batt_25in',
  ...indexedKeys('battsm', 4),
  'batt_co2',
  'batt_cellgateway',
  'batt_lightning',
  ...indexedKeys('batleak', 4)
] as const;
const measurement = z.number().optional();
const measurementSchema = z.object(
  Object.fromEntries(measurementKeys.map(key => [key, measurement])) as Record<
    (typeof measurementKeys)[number],
    typeof measurement
  >
);
const rowSchema = measurementSchema.extend({
  dateutc: epochMillis.optional(),
  date: instant.optional()
});
const outputSchema = selectionSchema.extend({
  observedAt: instant,
  measurements: measurementSchema
});
const stateSchema = z.object({
  version: z.literal(1),
  source: z.string(),
  activatedAt: epochMillis,
  seen: z.array(seenEntrySchema).max(1441)
});
const day = 86_400_000;
const eventId = (row: z.infer<typeof outputSchema>) => `${row.macAddress}:${row.observedAt}`;
const connectionId = (token: string, applicationKey: string) =>
  createHash('sha256')
    .update(JSON.stringify([token, applicationKey]))
    .digest('hex');

export const stationReadings = triggerGroup(spec, {
  key: 'station_readings',
  name: 'Weather Station Readings',
  eventSchema: outputSchema,
  selectionSchema
})
  .routingMatchers(async ({ auth }) => [
    { credentialId: connectionId(auth.token, auth.applicationKey) }
  ])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const { macAddress } = parseWithServiceError(
        selectionSchema,
        ctx.input.selection,
        'Choose a station MAC address from List Devices.'
      );
      const station = macAddress.toUpperCase();
      const source = station;
      const now = Date.now();
      const saved =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'Invalid Ambient Weather reading checkpoint.'
            );
      if (saved && saved.source !== source) {
        throw createApiServiceError(
          'The Ambient Weather checkpoint is for a different station.'
        );
      }
      const rows = parseWithServiceError(
        z.array(rowSchema).max(288),
        await new Client(ctx.auth).getDeviceData(macAddress, { limit: 288, endDate: now }),
        'Ambient Weather returned invalid station readings.'
      );
      const activatedAt = saved?.activatedAt ?? now;
      const cutoff = Math.max(activatedAt, now - day);
      const seen = new Map((saved?.seen ?? []).map(row => [row.key, row]));
      const events: { payload: z.infer<typeof outputSchema>; idempotencyKey: string }[] = [];
      for (const { dateutc, date, ...measurements } of rows) {
        const at = dateutc ?? (date ? Date.parse(date) : undefined);
        if (at === undefined || at <= activatedAt || at < cutoff || at > now) continue;
        const payload = {
          macAddress: station,
          observedAt: new Date(at).toISOString(),
          measurements
        };
        const idempotencyKey = eventId(payload);
        const key = seenEntryKey(idempotencyKey);
        if (seen.has(key)) continue;
        seen.set(key, { key, at });
        events.push({ payload, idempotencyKey });
      }
      events.sort((a, b) => a.payload.observedAt.localeCompare(b.payload.observedAt));
      return {
        events,
        updatedState: {
          version: 1,
          source,
          activatedAt,
          // A reading is keyed by its minute; 24 hours can contain 1441 minute boundaries.
          seen: pruneSeenEntries(seen.values(), { cutoff, maxEntries: 1441 })
        }
      };
    }
  })
  .build();

export const weatherReadingRecorded = SlateTrigger.create(spec, {
  key: 'weather_reading_recorded',
  name: 'Weather Reading Recorded',
  description:
    'Occurs when a new historical reading is published for the selected weather station.'
})
  .triggerGroup(stationReadings)
  .input(outputSchema)
  .output(outputSchema)
  .eventAttributes(['macAddress'])
  .matches(payload => outputSchema.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: 'weather.reading_recorded',
    id: eventId(input),
    output: input
  }))
  .build();
