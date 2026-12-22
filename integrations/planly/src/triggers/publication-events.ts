import {
  assertNewPageToken,
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  seenEntryKey,
  seenEntrySchema,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import {
  requiredString,
  responseData,
  responseItems,
  responseRecord,
  teamIdSchema
} from '../lib/responses';
import { spec } from '../spec';

const pageBudget = 4;
const day = 86_400_000;
const selectionSchema = z.object({ teamId: teamIdSchema });
const status = z.union([z.literal('published'), z.literal('failed')]);
const outputSchema = z.object({
  teamId: z.string().min(1),
  scheduleGroupId: z.string().min(1),
  status,
  scheduledFor: z.string().nullable().optional()
});
const rowSchema = z.object({
  id: z.string().min(1),
  status: z.union([z.string().min(1), z.number().int()]),
  publishOn: z.string().nullable().optional(),
  publish_on: z.string().nullable().optional()
});
const pageSchema = z.object({
  rows: z.array(rowSchema),
  next: z.string().min(1).nullish()
});
const scanSchema = z.object({
  from: z.number().finite(),
  through: z.number().finite(),
  cursors: z.array(z.string().min(1)).min(1)
});
const stateSchema = z.object({
  teamId: z.string(),
  seeded: z.boolean(),
  lastComplete: z.number().finite().nullable(),
  scan: scanSchema.nullable(),
  seen: z.array(seenEntrySchema)
});
const account = (token: string) => seenEntryKey(token);
const eventKey = (event: z.infer<typeof outputSchema>) =>
  `${event.teamId}:${event.scheduleGroupId}:${event.status}`;
const publicationStatus = (value: string | number) => {
  switch (String(value).toLowerCase()) {
    case '3':
    case 'published':
      return 'published' as const;
    case '4':
    case 'failed':
      return 'failed' as const;
    default:
      return null;
  }
};

export const publicationEvents = triggerGroup(spec, {
  key: 'publication_events',
  name: 'Publication Events',
  description: 'Watch publication outcomes for schedule groups in one Planly team.',
  selectionSchema,
  eventSchema: outputSchema
})
  .selectionOptions({
    teamId: {
      list: async ctx => {
        if (ctx.input.pageToken != null) {
          throw createApiServiceError('Planly team discovery does not accept a page token.');
        }
        const rows = responseItems(responseData(await new Client(ctx.auth).listTeams()), [
          'teams'
        ]);
        const query = ctx.input.query?.trim().toLowerCase();
        const teams = new Map<string, { value: string; label: string }>();
        for (const row of rows) {
          const team = responseRecord(row, 'team');
          const value = requiredString(team.id, 'team ID');
          const label = requiredString(team.name, 'team name');
          if (!query || `${label} ${value}`.toLowerCase().includes(query)) {
            teams.set(value, { value, label });
          }
        }
        return { options: [...teams.values()], nextPageToken: null };
      }
    }
  })
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const { teamId } = parseWithServiceError(
        selectionSchema,
        ctx.input.selection,
        'Select a Planly team to watch.'
      );
      const prior: z.infer<typeof stateSchema> =
        ctx.input.state == null
          ? { teamId, seeded: false, lastComplete: null, scan: null, seen: [] }
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'Invalid saved Planly publication state.'
            );
      if (prior.teamId !== teamId) {
        throw createApiServiceError('Saved Planly publication state belongs to another team.');
      }
      const now = Date.now();
      const through = prior.scan?.through ?? now;
      const from =
        prior.scan?.from ?? Math.max(through - 2 * day, (prior.lastComplete ?? through) - day);
      const seen = new Map(prior.seen.map(entry => [entry.key, entry]));
      const cursors = new Set(prior.scan?.cursors);
      let cursor = prior.scan?.cursors.at(-1);
      const events: { payload: z.infer<typeof outputSchema>; idempotencyKey: string }[] = [];
      const client = new Client(ctx.auth);
      for (let pageNumber = 0; pageNumber < pageBudget; pageNumber++) {
        const response = await client.listScheduleGroups(teamId, {
          filter: { status: [3, 4] },
          dateRange: {
            since: new Date(from).toISOString(),
            until: new Date(through).toISOString()
          },
          pagination: { cursor, pageSize: 50, orderBy: ['CreatedAt', 'desc'] }
        });
        const page = parseWithServiceError(
          pageSchema,
          responseData(response),
          'Invalid Planly schedule group page.'
        );
        for (const row of page.rows) {
          const observed = publicationStatus(row.status);
          if (!observed) continue; // A group can change while the provider pages the result.
          const payload = {
            teamId,
            scheduleGroupId: row.id,
            status: observed,
            scheduledFor: row.publishOn === undefined ? row.publish_on : row.publishOn
          };
          const idempotencyKey = eventKey(payload);
          const key = seenEntryKey(idempotencyKey);
          if (prior.seeded && !seen.has(key)) events.push({ payload, idempotencyKey });
          seen.set(key, { key, at: through });
        }
        cursor = page.next ?? undefined;
        if (!cursor) break;
        assertNewPageToken(cursors, cursor, () =>
          createApiServiceError('Planly repeated a schedule cursor.')
        );
      }
      if (cursor) ctx.warn('planly_publication_poll_continuation');
      return {
        events,
        updatedState: {
          ...prior,
          seeded: prior.seeded || cursor === undefined,
          lastComplete: cursor ? prior.lastComplete : through,
          scan: cursor ? { from, through, cursors: [...cursors] } : null,
          seen: [...seen.values()].filter(entry => entry.at >= through - 3 * day)
        }
      };
    }
  })
  .routingMatchers(async ({ auth }) => [{ account: account(auth.token) }])
  .build();

const publicationTrigger = (status: 'published' | 'failed', name: string) => {
  const schema = outputSchema.extend({ status: z.literal(status) });
  return SlateTrigger.create(spec, { key: `schedule_group_${status}`, name })
    .triggerGroup(publicationEvents)
    .input(schema)
    .output(schema)
    .eventAttributes(['teamId', 'scheduleGroupId', 'status'])
    .matches(value => schema.safeParse(value).success)
    .map(async ({ input }) => ({
      type: `schedule_group.${status}`,
      id: eventKey(input),
      output: input
    }))
    .build();
};

export const groupPublished = publicationTrigger('published', 'Schedule Group Published');
export const groupFailed = publicationTrigger('failed', 'Schedule Group Failed');
