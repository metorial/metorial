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
import { OpenWeatherClient } from '../lib/client';
import { spec } from '../spec';

const selectionSchema = z.object({
  latitude: z.number().min(-90).max(90).describe('Latitude of the location to monitor.'),
  longitude: z.number().min(-180).max(180).describe('Longitude of the location to monitor.')
});
const unixSeconds = z.int().nonnegative();
const alertSchema = z.object({
  sender_name: z.string().min(1),
  event: z.string().min(1),
  start: unixSeconds,
  end: unixSeconds,
  description: z.string().optional(),
  tags: z.array(z.string()).optional()
});
const responseSchema = z.object({
  lat: z.number(),
  lon: z.number(),
  alerts: z.array(alertSchema).optional()
});
const eventSchema = selectionSchema.extend({
  sender: z.string().min(1),
  headline: z.string().min(1),
  startsAt: unixSeconds,
  endsAt: unixSeconds,
  description: z.string().optional(),
  tags: z.array(z.string()).optional()
});
const stateSchema = selectionSchema.extend({ seen: z.array(seenEntrySchema).max(1_000) });
const graceSeconds = 86_400;

const eventId = (event: z.infer<typeof eventSchema>) =>
  `weather-alert:${seenEntryKey(
    JSON.stringify([
      event.latitude,
      event.longitude,
      event.sender,
      event.headline,
      event.startsAt,
      event.endsAt
    ])
  )}`;

export const weatherAlerts = triggerGroup(spec, {
  key: 'weather_alerts',
  name: 'Government Weather Alerts',
  description: 'Watch government weather alerts for one location with One Call 3.0.',
  selectionSchema,
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const location = parseWithServiceError(
        selectionSchema,
        ctx.input.selection,
        'Select latitude and longitude for government weather alerts.'
      );
      const checkpoint =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'Invalid weather alert checkpoint.'
            );
      if (
        checkpoint &&
        (checkpoint.latitude !== location.latitude ||
          checkpoint.longitude !== location.longitude)
      )
        throw createApiServiceError(
          'The weather alert checkpoint does not match this location.'
        );

      const client = new OpenWeatherClient({ apiKey: ctx.auth.token });
      const { alerts = [] } = parseWithServiceError(
        responseSchema,
        await client.getOneCall(location.latitude, location.longitude, [
          'current',
          'minutely',
          'hourly',
          'daily'
        ]),
        'OpenWeather returned an invalid government weather alert response.'
      );
      const now = Math.floor(Date.now() / 1_000);
      const cutoff = now - graceSeconds;
      const known = new Map(
        checkpoint?.seen.filter(entry => entry.at >= cutoff).map(e => [e.key, e])
      );
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];

      for (const alert of alerts) {
        if (alert.end < alert.start)
          throw createApiServiceError(
            'OpenWeather returned an alert that ends before it starts.'
          );
        if (alert.end <= now) continue;

        const payload = {
          ...location,
          sender: alert.sender_name,
          headline: alert.event,
          startsAt: alert.start,
          endsAt: alert.end,
          description: alert.description,
          tags: alert.tags
        };
        const key = eventId(payload);
        if (ctx.input.state != null && !known.has(key))
          events.push({ payload, idempotencyKey: key });
        known.set(key, { key, at: alert.end });
      }

      return {
        events,
        updatedState: {
          ...location,
          seen: pruneSeenEntries(known.values(), {
            cutoff,
            maxEntries: 1_000,
            onOverflow: dropped =>
              ctx.warn({ message: 'openweather_alert_checkpoint_full', dropped })
          })
        }
      };
    }
  })
  .routingMatchers(async ({ auth }) => [
    { credentialId: seenEntryKey(`openweather:alerts:${auth.token}`) }
  ])
  .build();

export const governmentWeatherAlert = SlateTrigger.create(spec, {
  key: 'government_weather_alert',
  name: 'Government Weather Alert',
  description: 'A new government alert is detected for the selected location.'
})
  .triggerGroup(weatherAlerts)
  .input(eventSchema)
  .output(eventSchema)
  .eventAttributes(['sender', 'tags'])
  .matches(payload => {
    const parsed = eventSchema.safeParse(payload);
    return parsed.success && parsed.data.endsAt >= parsed.data.startsAt;
  })
  .map(async ({ input }) => ({
    type: 'weather_alert.detected',
    id: eventId(input),
    output: input
  }))
  .build();
