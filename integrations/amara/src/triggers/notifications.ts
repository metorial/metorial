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
  team_subtitle_notifications: ['subtitles-published', 'subtitle-unpublished']
} as const;
const allowed = new Set<string>(Object.values(families).flat());
const sequence = z.number().int().nonnegative();
const selectionSchema = z.object({
  teamSlug: z
    .string()
    .regex(/^[A-Za-z0-9_-]{1,128}$/)
    .describe('Slug of the Amara Enterprise team with notifications configured.')
});
const row = z.object({
  number: sequence.positive(),
  timestamp: z.iso.datetime({ offset: true }),
  data: z
    .object({
      event: z.string().min(1),
      primary_team: z.string().nullish()
    })
    .passthrough()
});
const eventSchema = row.extend({ teamSlug: selectionSchema.shape.teamSlug, id: z.string() });
const checkpoint = selectionSchema.extend({ lastNumber: sequence });
const response = z.object({
  objects: z.array(z.looseObject({ number: sequence.positive() })),
  meta: z.object({ offset: sequence })
});
const batchSize = 20;

export const notificationEvents = triggerGroup(spec, {
  key: 'team_notifications',
  name: 'Amara team notifications',
  eventSchema,
  selectionSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const { teamSlug } = parseWithServiceError(
        selectionSchema,
        ctx.input.selection,
        'Select an Amara team.'
      );
      const state =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              checkpoint,
              ctx.input.state,
              'Invalid Amara team notification checkpoint.'
            );
      if (state && state.teamSlug !== teamSlug)
        throw createApiServiceError('The Amara checkpoint belongs to a different team.');
      const client = new Client(ctx.auth);
      const read = async (offset: number, limit: number) => {
        const page = parseWithServiceError(
          response,
          await client.listNotifications(teamSlug, { offset, limit }),
          'Amara returned invalid team notifications.'
        );
        if (page.meta.offset !== offset)
          throw createApiServiceError('Amara returned an unexpected notification offset.');
        return page.objects;
      };
      const head = (await read(0, 1))[0]?.number ?? 0;
      if (!state) return { events: [], updatedState: { teamSlug, lastNumber: head } };
      if (head < state.lastNumber) {
        // The history was reset; failing here would repeat on every later check.
        ctx.warn('amara_notifications_history_reset');
        return { events: [], updatedState: { teamSlug, lastNumber: head } };
      }
      if (head === state.lastNumber) return { events: [] };
      const lastNumber = Math.min(head, state.lastNumber + batchSize);
      const pending = await read(head - lastNumber, lastNumber - state.lastNumber);
      // Validate every sequence number: new writes can shift offset pagination,
      // or the provider may have truncated history. Neither should skip events.
      if (
        pending.length !== lastNumber - state.lastNumber ||
        pending.some((entry, index) => entry.number !== lastNumber - index)
      ) {
        throw createApiServiceError(
          'Amara team notifications are not contiguous at the saved checkpoint. Retry the scan.'
        );
      }
      const events = pending.reverse().flatMap(raw => {
        const entry = row.safeParse(raw).data;
        if (!entry) {
          ctx.warn('amara_notification_skipped');
          return [];
        }
        if (!allowed.has(entry.data.event)) return [];
        const id = `${teamSlug}:${entry.number}`;
        return [{ payload: { ...entry, teamSlug, id }, idempotencyKey: id }];
      });
      if (lastNumber < head)
        ctx.warn({
          message: 'amara_notifications_budget: Team notifications remain pending.'
        });
      return { events, updatedState: { teamSlug, lastNumber } };
    }
  })
  .routingMatchers(async ctx => [{ username: ctx.auth.username }])
  .build();

const output = eventSchema.omit({ id: true }).extend({ event: z.string() });
export const notificationTriggers = Object.entries(families).map(([key, events]) =>
  SlateTrigger.create(spec, {
    key,
    name: key.replaceAll('_', ' ').replace(/^./, c => c.toUpperCase())
  })
    .triggerGroup(notificationEvents)
    .input(eventSchema)
    .output(output)
    .eventAttributes(['teamSlug', 'event'])
    .matches(payload => {
      const parsed = eventSchema.safeParse(payload);
      return parsed.success && events.some(event => event === parsed.data.data.event);
    })
    .map(async ({ input: { id, ...output } }) => ({
      id,
      type: `notification.${output.data.event.replaceAll('-', '_')}`,
      output: { ...output, event: output.data.event }
    }))
    .build()
);
