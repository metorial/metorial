import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { MapboxClient } from '../lib/client';
import { spec } from '../spec';

const username = z.string().regex(/^[A-Za-z0-9_-]+$/);
const id = z.string().min(1).max(128);
const timestamp = z.iso.datetime({ offset: true });
const recentLimit = 100;
const upload = z.object({
  id,
  owner: username,
  tileset: z.string().min(1),
  name: z.string().nullish(),
  complete: z.boolean().optional(),
  error: z.string().nullish(),
  created: z.unknown().optional(),
  modified: z.unknown().optional(),
  progress: z.number().min(0).max(1).optional()
});
const uploadDates = z.object({ created: timestamp, modified: timestamp });
const status = z.enum(['completed', 'failed']);
const notification = z.object({
  uploadId: id,
  tilesetId: z.string(),
  status,
  name: z.string().nullable(),
  error: z.string().nullable(),
  createdAt: timestamp,
  modifiedAt: timestamp
});
const checkpoint = z.object({
  username,
  activatedAt: z.number().int().nonnegative(),
  through: z.number().int().nonnegative(),
  reported: z.array(z.string()).max(recentLimit)
});
type Notification = z.infer<typeof notification>;
const eventId = (item: Notification) => `${item.uploadId}:${item.status}`;
const getUsername = (value: string) =>
  parseWithServiceError(username, value, 'Enter a valid Mapbox username to watch uploads.');

export const uploadEvents = triggerGroup(spec, {
  key: 'uploads',
  name: 'Mapbox Uploads',
  description: 'Watch recently submitted Mapbox Uploads API jobs for success or failure.',
  eventSchema: notification
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const owner = getUsername(ctx.config.username);
      const now = Date.now();
      const state =
        ctx.input.state === null
          ? { username: owner, activatedAt: now, through: now, reported: [] }
          : parseWithServiceError(
              checkpoint,
              ctx.input.state,
              'Invalid Mapbox upload checkpoint.'
            );
      if (state.username !== owner || state.activatedAt > state.through)
        throw createApiServiceError(
          'The upload checkpoint does not match this Mapbox account.'
        );
      if (now < state.through) return { events: [] };
      const client = new MapboxClient({ token: ctx.auth.token, username: owner });
      const rows = parseWithServiceError(
        z.array(upload).max(recentLimit),
        await client.listUploads({ limit: recentLimit }),
        'Mapbox returned an invalid list of uploads.'
      );
      if (rows.some(row => row.owner !== owner))
        throw createApiServiceError('Mapbox returned uploads for a different account.');
      const previouslyReported = new Set(state.reported);
      const reported = new Set<string>();
      const events: { payload: Notification; idempotencyKey: string }[] = [];
      let coversPreviousPoll = false;
      for (const row of rows) {
        // A sparse row cannot establish that an outcome occurred after
        // activation, but other rows can still be processed in this poll.
        const dates = uploadDates.safeParse(row);
        if (!dates.success) continue;
        const { created, modified } = dates.data;
        if (Date.parse(created) <= state.through) coversPreviousPoll = true;
        const modifiedAt = Date.parse(modified);
        const failed = Boolean(row.error);
        if (!failed && row.complete !== true && row.progress !== 1) continue;
        if (modifiedAt <= state.activatedAt || modifiedAt > now) continue;
        const payload: Notification = {
          uploadId: row.id,
          tilesetId: row.tileset,
          status: failed ? 'failed' : 'completed',
          name: row.name ?? null,
          error: row.error ?? null,
          createdAt: created,
          modifiedAt: modified
        };
        const idempotencyKey = eventId(payload);
        if (!previouslyReported.has(idempotencyKey) && !reported.has(idempotencyKey))
          events.push({ payload, idempotencyKey });
        reported.add(idempotencyKey);
      }
      if (rows.length === recentLimit && !coversPreviousPoll)
        ctx.warn({
          message:
            'Mapbox’s recent uploads listing may not cover all uploads since the previous poll.',
          reason: 'mapbox_upload_poll_window_full'
        });
      return { events, updatedState: { ...state, through: now, reported: [...reported] } };
    }
  })
  .routingMatchers(async ({ config }) => [{ username: getUsername(config.username) }])
  .build();

export const uploadTriggers = status.options.map(outcome =>
  SlateTrigger.create(spec, {
    key: `upload_${outcome}`,
    name: outcome === 'completed' ? 'Upload Completed' : 'Upload Failed',
    description: `A Mapbox upload ${outcome === 'completed' ? 'finished successfully' : 'failed'}.`
  })
    .triggerGroup(uploadEvents)
    .input(notification)
    .output(notification)
    .eventAttributes(['uploadId', 'tilesetId', 'status'])
    .matches(payload => {
      const parsed = notification.safeParse(payload);
      return parsed.success && parsed.data.status === outcome;
    })
    .map(async ({ input }) => ({
      type: `upload.${outcome}`,
      id: eventId(input),
      output: input
    }))
    .build()
);
