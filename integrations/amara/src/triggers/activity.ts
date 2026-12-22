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

const families = {
  video: [
    'video-added',
    'video-title-changed',
    'video-url-added',
    'video-url-edited',
    'video-url-deleted',
    'video-deleted',
    'video-moved-from-team',
    'video-moved-to-team'
  ],
  subtitle: [
    'version-added',
    'version-approved',
    'version-rejected',
    'version-accepted',
    'version-declined'
  ],
  comment: ['comment-added'],
  membership: ['member-joined', 'member-left'],
  subtitle_request: [
    'collab-join',
    'collab-leave',
    'collab-assign',
    'collab-reassign',
    'collab-unassign',
    'collab-state-change',
    'collab-team-change',
    'collab-auto-unassigned',
    'collab-deadline-passed',
    'collab-delete'
  ]
} as const;
const knownTypes = new Set<string>(Object.values(families).flat());
const selectionSchema = z.object({
  scope: z.enum(['team', 'video', 'user']).describe('Which Amara activity feed to watch.'),
  resourceId: z
    .string()
    .regex(/^[A-Za-z0-9_@$-]{1,128}$/)
    .describe(
      'Amara team slug, video ID, or username (or id$ followed by a user ID), according to the selected feed.'
    )
});
const instant = z.iso.datetime({ offset: true });
const activity = z
  .object({
    type: z.string().min(1),
    date: instant,
    user: z
      .object({ id: z.string().min(1) })
      .passthrough()
      .nullish(),
    video: z.string().nullish(),
    language: z.string().nullish()
  })
  .passthrough();
const eventSchema = selectionSchema.extend({
  id: z.string(),
  activity
});
const checkpointSchema = selectionSchema.extend({
  version: z.literal(1),
  from: z.number().int().nonnegative().max(8_640_000_000_000_000).multipleOf(1000),
  windowMs: z.number().int().min(1000).max(3_600_000).multipleOf(1000)
});
const page = z.object({
  meta: z.object({
    limit: z.number().int().positive(),
    offset: z.number().int().nonnegative(),
    next: z.string().nullable()
  }),
  objects: z.array(z.unknown())
});
const pageSize = 20;
const maxReads = 8;
const maxPagesPerWindow = 4;
const maxWindow = 60 * 60 * 1000;
const safetyLag = 2 * 60 * 1000;
const tick = 1000;
const iso = (value: number) => new Date(value).toISOString();
const fingerprint = (
  source: z.infer<typeof selectionSchema>,
  record: z.infer<typeof activity>
) =>
  createHash('sha256')
    .update(
      JSON.stringify([
        source.scope,
        source.resourceId,
        record.type,
        new Date(record.date).toISOString(),
        record.user?.id,
        record.video,
        record.language,
        record.title,
        record.url,
        record.old_url,
        record.new_url,
        record.role,
        record.team_role,
        record.team_change_type,
        record.team_changed,
        record.state_change,
        typeof record.assignee === 'object' &&
        record.assignee !== null &&
        'id' in record.assignee
          ? record.assignee.id
          : record.assignee
      ])
    )
    .digest('hex');

export const activityEvents = triggerGroup(spec, {
  key: 'activity',
  name: 'Amara activity',
  eventSchema,
  selectionSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const source = parseWithServiceError(
        selectionSchema,
        ctx.input.selection,
        'Select an Amara activity feed.'
      );
      const now = Math.floor((Date.now() - safetyLag) / tick) * tick;
      const state =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              checkpointSchema,
              ctx.input.state,
              'Invalid Amara activity checkpoint.'
            );
      if (state && (state.scope !== source.scope || state.resourceId !== source.resourceId)) {
        throw createApiServiceError(
          'The Amara checkpoint belongs to a different activity feed.'
        );
      }
      const client = new Client(ctx.auth);
      const read =
        source.scope === 'team'
          ? client.getTeamActivity.bind(client)
          : source.scope === 'video'
            ? client.getVideoActivity.bind(client)
            : client.getUserActivity.bind(client);
      let from = state?.from ?? now;
      let windowMs = state?.windowMs ?? maxWindow;
      const events = new Map<
        string,
        { payload: z.infer<typeof eventSchema>; idempotencyKey: string }
      >();
      let remaining = maxReads;
      // Check feed access on first use, but do not deliver historical activity.
      if (!state) await read(source.resourceId, { limit: 1 });
      while (from < now && remaining > 0) {
        let to = Math.min(now, from + windowMs);
        let completed = false;
        while (!completed && remaining > 0) {
          // A window cannot be split below one tick, so a dense tick is read to the end
          // regardless of the budget. Capping it would stall the feed for good.
          const dense = to - from <= tick;
          let offset = 0;
          let rows: z.infer<typeof activity>[] = [];
          for (let count = 0; dense || (count < maxPagesPerWindow && remaining > 0); count++) {
            remaining--;
            const result = parseWithServiceError(
              page,
              await read(source.resourceId, {
                // The provider defines these filters as strict. Include the lower
                // boundary in our own half-open interval, including exact seconds.
                after: iso(Math.max(0, from - tick)),
                before: iso(to),
                limit: pageSize,
                offset
              }),
              'Amara returned an invalid activity page.'
            );
            if (result.meta.offset !== offset)
              throw createApiServiceError('Amara returned an unexpected activity offset.');
            // One unusable record must not block the rest of the feed.
            for (const raw of result.objects) {
              const record = activity.safeParse(raw);
              if (record.success) rows.push(record.data);
              else ctx.warn('amara_activity_record_skipped');
            }
            if (!result.meta.next) {
              for (const record of rows) {
                const time = Date.parse(record.date);
                if (time < from || time >= to || !knownTypes.has(record.type)) continue;
                const id = fingerprint(source, record);
                events.set(id, {
                  payload: { ...source, id, activity: record },
                  idempotencyKey: id
                });
              }
              from = to;
              windowMs = Math.min(maxWindow, windowMs * 2);
              completed = true;
              break;
            }
            offset += result.meta.limit;
          }
          if (completed) break;
          windowMs = Math.max(tick, Math.floor((to - from) / (tick * 2)) * tick);
          to = from + windowMs;
        }
        if (!completed) break;
      }
      if (from < now)
        ctx.warn({
          message: 'amara_activity_budget: Activity remains pending at the saved checkpoint.'
        });
      return {
        events: [...events.values()],
        updatedState: { ...source, version: 1, from, windowMs }
      };
    }
  })
  .routingMatchers(async ctx => [{ username: ctx.auth.username }])
  .build();

const output = selectionSchema.extend({
  activityType: z.string(),
  occurredAt: instant,
  actorId: z.string().nullish(),
  videoId: z.string().nullish(),
  language: z.string().nullish(),
  activity
});
export const activityTriggers = Object.entries(families).map(([family, types]) =>
  SlateTrigger.create(spec, {
    key: `${family}_activity`,
    name: `${family.replaceAll('_', ' ').replace(/^./, c => c.toUpperCase())} activity`
  })
    .triggerGroup(activityEvents)
    .input(eventSchema)
    .output(output)
    .eventAttributes(['resourceId', 'activityType', 'actorId', 'videoId', 'language'])
    .matches(payload => {
      const parsed = eventSchema.safeParse(payload);
      return parsed.success && types.some(type => type === parsed.data.activity.type);
    })
    .map(async ({ input }) => ({
      id: input.id,
      type: `activity.${input.activity.type.replaceAll('-', '_')}`,
      output: {
        scope: input.scope,
        resourceId: input.resourceId,
        activityType: input.activity.type,
        occurredAt: input.activity.date,
        actorId: input.activity.user?.id,
        videoId: input.activity.video,
        language: input.activity.language,
        activity: input.activity
      }
    }))
    .build()
);
