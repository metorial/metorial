import {
  parseWithServiceError,
  pruneSeenEntries,
  SlateTrigger,
  seenEntryKey,
  seenEntrySchema,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { apodPollingLookbackDays, NasaClient } from '../lib/client';
import { spec } from '../spec';

const dayMs = 86_400_000;
const dateBefore = (now: number, days: number) =>
  new Date(now - days * dayMs).toISOString().slice(0, 10);
const checkpointLimit = 4_000;
const checkpointSchema = z.object({ seen: z.array(seenEntrySchema).max(checkpointLimit) });
const catalogId = z.union([z.string().min(1), z.number()]).transform(String);
const readSeen = (state: unknown) =>
  parseWithServiceError(
    checkpointSchema,
    state ?? { seen: [] },
    'Invalid NASA event checkpoint.'
  ).seen;

function collect<T>(
  candidates: T[],
  eventId: (event: T) => string,
  seen: ReturnType<typeof readSeen>,
  now: number,
  retentionDays: number,
  onOverflow: (dropped: number) => void
) {
  const cutoff = now - retentionDays * dayMs;
  const known = new Map(seen.filter(entry => entry.at >= cutoff).map(e => [e.key, e]));
  const events: { payload: T; idempotencyKey: string }[] = [];
  for (const payload of candidates) {
    const idempotencyKey = eventId(payload);
    const key = seenEntryKey(idempotencyKey);
    if (!known.has(key)) events.push({ payload, idempotencyKey });
    known.set(key, { key, at: now });
  }
  return {
    events,
    updatedState: {
      seen: pruneSeenEntries(known.values(), {
        cutoff,
        maxEntries: checkpointLimit,
        onOverflow
      })
    }
  };
}

const apodReceipt = z.object({
  date: z.iso.date(),
  post_id: z.number().optional(),
  title: z.string().min(1),
  media_type: z.string().min(1),
  explanation: z.string(),
  permalink: z.string().nullish(),
  url: z.string().min(1),
  hdurl: z.string().nullish()
});
const apodEvent = z.object({
  date: z.iso.date(),
  postId: z.number().optional(),
  title: z.string().min(1),
  mediaType: z.string().min(1),
  explanation: z.string(),
  articleUrl: z.string().min(1),
  imageUrl: z.string().min(1).optional()
});

export const apodEntries = triggerGroup(spec, {
  key: 'apod_entries',
  name: 'Astronomy Picture of the Day',
  description: 'Watch new NASA Astronomy Picture of the Day entries.',
  eventSchema: apodEvent
})
  .polling({
    intervalSeconds: 3_600,
    pollEvents: async ctx => {
      const seen = readSeen(ctx.input.state);
      const now = Date.now();
      const startDate = dateBefore(now, apodPollingLookbackDays);
      const endDate = dateBefore(now, 0);
      const result = await new NasaClient(ctx.auth).listApodForPolling(startDate, endDate);
      const entries = parseWithServiceError(
        z.array(apodReceipt),
        Array.isArray(result) ? result : [result],
        'NASA returned invalid Astronomy Picture of the Day entries.'
      );
      const candidates = entries
        .filter(row => row.date >= startDate && row.date <= endDate)
        .sort((left, right) => left.date.localeCompare(right.date))
        .map(row => ({
          date: row.date,
          postId: row.post_id,
          title: row.title,
          mediaType: row.media_type,
          explanation: row.explanation,
          articleUrl: row.permalink || row.url,
          ...(row.media_type === 'image' && row.hdurl ? { imageUrl: row.hdurl } : {})
        }));
      return collect(
        candidates,
        row => row.date,
        seen,
        now,
        7,
        dropped => ctx.warn({ message: 'nasa_apod_checkpoint_full', dropped })
      );
    }
  })
  .routingMatchers(async () => [{ feed: 'nasa.apod' }])
  .build();

export const astronomyPicturePublished = SlateTrigger.create(spec, {
  key: 'astronomy_picture_published',
  name: 'Astronomy Picture of the Day Published',
  description:
    'NASA publishes a new daily astronomy entry, which can include a picture or video.'
})
  .triggerGroup(apodEntries)
  .input(apodEvent)
  .output(apodEvent)
  .eventAttributes(['postId', 'mediaType'])
  .matches(payload => apodEvent.safeParse(payload).success)
  .map(async ({ input }) => ({ type: 'apod.published', id: input.date, output: input }))
  .build();

const naturalEvent = z.object({
  eventId: z.string().min(1),
  title: z.string().min(1),
  description: z.string().optional(),
  eventUrl: z.string().min(1),
  categoryIds: z.array(z.string()),
  sources: z.array(z.object({ id: z.string(), url: z.string() })),
  geometry: z.array(
    z.looseObject({
      date: z.iso.datetime({ offset: true }),
      type: z.enum(['Point', 'Polygon']),
      coordinates: z.array(z.unknown())
    })
  )
});
const eonetResponse = z.object({
  events: z.array(
    z.object({
      id: z.string().min(1),
      title: z.string().min(1),
      description: z.string().nullish(),
      link: z.string().min(1),
      closed: z.string().nullable(),
      categories: z.array(z.object({ id: catalogId })),
      sources: naturalEvent.shape.sources,
      geometry: naturalEvent.shape.geometry
    })
  )
});

export const naturalEvents = triggerGroup(spec, {
  key: 'natural_events',
  name: 'Natural Events',
  description: 'Watch natural events listed as open in the NASA EONET catalog.',
  eventSchema: naturalEvent
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const seen = readSeen(ctx.input.state);
      const { events } = parseWithServiceError(
        eonetResponse,
        // The full open catalog holds thousands of stale events, more than the checkpoint.
        await new NasaClient(ctx.auth).getEonetEvents({ status: 'open', days: 30 }),
        'NASA returned an invalid EONET event list.'
      );
      const candidates = events
        .filter(row => row.closed === null)
        .map(row => ({
          eventId: row.id,
          title: row.title,
          description: row.description ?? undefined,
          eventUrl: row.link,
          categoryIds: row.categories.map(category => category.id),
          sources: row.sources,
          geometry: row.geometry
        }));
      const result = collect(
        candidates,
        row => row.eventId,
        seen,
        Date.now(),
        30,
        dropped => ctx.warn({ message: 'nasa_eonet_checkpoint_full', dropped })
      );
      return ctx.input.state == null ? { ...result, events: [] } : result;
    }
  })
  .routingMatchers(async () => [{ feed: 'nasa.eonet' }])
  .build();

export const naturalEventDetected = SlateTrigger.create(spec, {
  key: 'natural_event_detected',
  name: 'Natural Event Detected',
  description: 'A natural event appears in the open NASA EONET catalog.'
})
  .triggerGroup(naturalEvents)
  .input(naturalEvent)
  .output(naturalEvent)
  .eventAttributes(['eventId', 'categoryIds'])
  .matches(payload => naturalEvent.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: 'natural_event.detected',
    id: input.eventId,
    output: input
  }))
  .build();

const linkedEvents = z.array(z.object({ activityID: z.string(), link: z.string() }));
const donkiReceipt = z.object({
  messageID: z.string().min(1),
  messageType: z.string().min(1),
  messageIssueTime: z.union([
    z.iso.datetime({ offset: true }),
    z.iso.datetime({ offset: true, precision: -1 })
  ]),
  messageURL: z.string().min(1),
  messageBody: z.string(),
  // Some notifications carry stringified links instead of the documented array.
  linkedEvents: z.unknown().optional()
});
const donkiEvent = z.object({
  messageId: z.string().min(1),
  messageType: z.string().min(1),
  issuedAt: donkiReceipt.shape.messageIssueTime,
  messageUrl: z.string().min(1),
  messageBody: z.string(),
  linkedEvents: linkedEvents.optional()
});

export const spaceWeatherNotifications = triggerGroup(spec, {
  key: 'space_weather_notifications',
  name: 'Space Weather Notifications',
  description: 'Watch experimental space weather notifications from NASA DONKI.',
  eventSchema: donkiEvent
})
  .polling({
    intervalSeconds: 3_600,
    pollEvents: async ctx => {
      const seen = readSeen(ctx.input.state);
      const now = Date.now();
      const rows = parseWithServiceError(
        z.array(donkiReceipt),
        await new NasaClient(ctx.auth).listDonkiNotificationsForPolling(
          dateBefore(now, 3),
          dateBefore(now, 0)
        ),
        'NASA returned invalid DONKI notifications.'
      );
      const candidates = rows.map(row => {
        const links = linkedEvents.safeParse(row.linkedEvents);
        return {
          messageId: row.messageID,
          messageType: row.messageType,
          issuedAt: row.messageIssueTime,
          messageUrl: row.messageURL,
          messageBody: row.messageBody,
          ...(links.success ? { linkedEvents: links.data } : {})
        };
      });
      return collect(
        candidates,
        row => row.messageId,
        seen,
        now,
        7,
        dropped => ctx.warn({ message: 'nasa_donki_checkpoint_full', dropped })
      );
    }
  })
  .routingMatchers(async () => [{ feed: 'nasa.donki' }])
  .build();

export const spaceWeatherNotificationPublished = SlateTrigger.create(spec, {
  key: 'space_weather_notification_published',
  name: 'Space Weather Notification Published',
  description: 'NASA DONKI publishes an experimental space weather notification.'
})
  .triggerGroup(spaceWeatherNotifications)
  .input(donkiEvent)
  .output(donkiEvent)
  .eventAttributes(['messageId', 'messageType'])
  .matches(payload => donkiEvent.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: 'space_weather_notification.published',
    id: input.messageId,
    output: input
  }))
  .build();
