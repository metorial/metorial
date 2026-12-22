import { createHash } from 'node:crypto';
import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { spec } from '../spec';
import { readActivityExport } from './export';

const hourMs = 60 * 60 * 1000;
const eventLimit = 1_000;
const hostnameSchema = z.string().trim().min(1).max(253);
const rowSchema = z.object({
  added_iso: z.iso.datetime({ offset: true }),
  path: z.string().nullish(),
  uuid: z.string().nullish(),
  session_id: z.string().nullish(),
  datapoint: z.string().min(1).nullish()
});
const outputSchema = z.object({
  hostname: z.string(),
  occurredAt: z.iso.datetime(),
  path: z.string().nullable(),
  pageLoadId: z.string().nullable(),
  eventName: z.string()
});
const eventSchema = outputSchema.extend({ id: z.string() });
type AnalyticsEvent = z.infer<typeof eventSchema>;

export const websiteActivity = triggerGroup(spec, {
  key: 'website_activity',
  name: 'Website Activity',
  description: 'Watch recent custom events for a selected website.',
  eventSchema
})
  .routingMatchers(async ({ auth, config }) => [
    {
      hostname: config.hostname,
      account: auth.userId ?? createHash('sha256').update(auth.token).digest('hex')
    }
  ])
  .polling({
    intervalSeconds: 900,
    async pollEvents({ auth, config }) {
      const hostname = parseWithServiceError(
        hostnameSchema,
        config.hostname,
        'Configure a Simple Analytics website hostname.'
      );
      const now = Date.now();
      const start = now - hourMs;
      const buckets = new Set(
        [start, now].map(time => new Date(time).toISOString().slice(0, 13))
      );
      const events: Array<{ payload: AnalyticsEvent; idempotencyKey: string }> = [];
      const occurrences = new Map<string, number>();

      for (const bucket of buckets) {
        const rows = await readActivityExport(auth, {
          hostname,
          start: bucket,
          end: bucket,
          fields: ['added_iso', 'path', 'uuid', 'session_id', 'datapoint'],
          type: 'events',
          timezone: 'UTC'
        });
        for (const raw of rows) {
          const row = parseWithServiceError(
            rowSchema,
            raw,
            'Simple Analytics returned an invalid activity export row.'
          );
          const millis = Date.parse(row.added_iso);
          if (millis < start || millis >= now) continue;
          const occurredAt = new Date(millis).toISOString();
          if (occurredAt.slice(0, 13) !== bucket) continue;
          const eventName = parseWithServiceError(
            z.string().min(1),
            row.datapoint,
            'Simple Analytics omitted the custom event name.'
          );
          const path = row.path ?? null;
          const pageLoadId = row.session_id ?? null;
          if (events.length >= eventLimit) {
            throw createApiServiceError(
              'The Simple Analytics activity poll exceeded 1,000 events.'
            );
          }
          // UUIDs can repeat. Count indistinguishable records within the export.
          const fingerprint = JSON.stringify([
            hostname,
            occurredAt,
            path,
            pageLoadId,
            eventName,
            row.uuid ?? null
          ]);
          const ordinal = (occurrences.get(fingerprint) ?? 0) + 1;
          occurrences.set(fingerprint, ordinal);
          const id = createHash('sha256').update(`${fingerprint}:${ordinal}`).digest('hex');
          events.push({
            payload: { id, hostname, occurredAt, path, pageLoadId, eventName },
            idempotencyKey: id
          });
        }
      }

      events.sort((left, right) =>
        left.payload.occurredAt.localeCompare(right.payload.occurredAt)
      );
      return { events };
    }
  })
  .build();

export const customEventRecorded = SlateTrigger.create(spec, {
  key: 'custom_event_recorded',
  name: 'Custom Event Recorded',
  description: 'A custom event was recorded on the selected website.'
})
  .triggerGroup(websiteActivity)
  .input(eventSchema)
  .output(outputSchema)
  .eventAttributes(['hostname', 'eventName'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input: { id, ...output } }) => ({
    id,
    type: 'custom_event.recorded',
    output
  }))
  .build();
