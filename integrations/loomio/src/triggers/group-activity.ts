import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const pageSize = 100;
const lagMs = 120_000;
const id = z.number().int().positive();
const selectionSchema = z.object({
  groupId: id.describe('Loomio group to watch. Choose a group or use its ID from list_groups.')
});
const outputSchema = z.object({
  id,
  groupId: id,
  topicId: id.nullish(),
  key: z.string(),
  title: z.string(),
  createdAt: z.string()
});
const eventSchema = z.object({
  type: z.enum(['discussion.created', 'poll.created']),
  id: z.string(),
  record: outputSchema
});
const stateSchema = z.object({
  instance: z.string(),
  groupId: id,
  through: z.number().int().nonnegative()
});
const offsetSchema = z.string().regex(/^(0|[1-9]\d{0,14})$/);
const recordSchema = z.object({
  id,
  group_id: id,
  topic_id: id.nullish(),
  key: z.string(),
  title: z.string(),
  created_at: z.string().refine(value => Number.isFinite(Date.parse(value)))
});

const instanceUrl = (baseUrl: string) => {
  let parsed: URL;
  try {
    parsed = new URL(baseUrl);
  } catch {
    throw createApiServiceError('Provide a valid Loomio instance URL.');
  }
  if (
    !['http:', 'https:'].includes(parsed.protocol) ||
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash
  ) {
    throw createApiServiceError(
      'Provide a Loomio instance URL without credentials or URL parameters.'
    );
  }
  return parsed.href.replace(/\/+$/, '');
};

export const groupActivity = triggerGroup(spec, {
  key: 'group_activity',
  name: 'Group Activity',
  description: 'Watch new discussions and polls in a Loomio group.',
  selectionSchema,
  eventSchema
})
  .selectionOptions({
    groupId: {
      list: async ctx => {
        const token = parseWithServiceError(
          offsetSchema.nullish(),
          ctx.input.pageToken,
          'Invalid Loomio group page token.'
        );
        const offset = Number(token ?? 0);
        const client = new Client({
          token: ctx.auth.token,
          baseUrl: instanceUrl(ctx.config.baseUrl),
          apiVersion: 'user0'
        });
        const { groups, meta } = await client.listGroupPage({ limit: pageSize, offset });
        const end = offset + groups.length;
        const more = meta?.total === undefined ? groups.length === pageSize : end < meta.total;
        if (groups.length > pageSize || (more && !groups.length)) {
          throw createApiServiceError('Loomio returned an invalid group page.');
        }
        return {
          options: groups.map(row => ({ value: row.id, label: row.name })),
          nextPageToken: more ? String(end) : null
        };
      }
    }
  })
  .routingMatchers(async ctx => [{ instance: instanceUrl(ctx.config.baseUrl) }])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const { groupId } = parseWithServiceError(
        selectionSchema,
        ctx.input.selection,
        'Select a Loomio group to watch.'
      );
      const instance = instanceUrl(ctx.config.baseUrl);
      if (ctx.input.state == null) {
        return { events: [], updatedState: { instance, groupId, through: Date.now() } };
      }
      const state = parseWithServiceError(
        stateSchema,
        ctx.input.state,
        'Loomio has an invalid group activity checkpoint.'
      );
      if (state.groupId !== groupId || state.instance !== instance) {
        throw createApiServiceError(
          'The Loomio checkpoint belongs to a different instance or group.'
        );
      }
      const through = Date.now() - lagMs;
      if (through <= state.through) return { events: [] };
      const client = new Client({
        token: ctx.auth.token,
        baseUrl: instance,
        apiVersion: 'user0'
      });
      const query = { groupId, status: 'all', limit: pageSize, compact: true } as const;
      const discussions = await client.listDiscussions(query);
      const polls = await client.listPolls(query);
      const sources = [
        {
          type: 'discussion.created',
          rows: discussions.discussions,
          total: discussions.meta?.total
        },
        { type: 'poll.created', rows: polls.polls, total: polls.meta?.total }
      ] as const;
      const events = new Map<
        string,
        { payload: z.infer<typeof eventSchema>; idempotencyKey: string }
      >();
      for (const { type, rows, total } of sources) {
        const records = parseWithServiceError(
          z.array(recordSchema).max(pageSize),
          rows,
          'Loomio returned an invalid group activity page.'
        );
        let oldest = Number.POSITIVE_INFINITY;
        for (const row of records) {
          if (row.group_id !== groupId) {
            throw createApiServiceError('Loomio returned a record from a different group.');
          }
          const created = Date.parse(row.created_at);
          oldest = Math.min(oldest, created);
          if (created < state.through || created >= through) continue;
          const key = `${type}:${row.id}`;
          events.set(key, {
            idempotencyKey: key,
            payload: {
              type,
              id: key,
              record: {
                id: row.id,
                groupId,
                topicId: row.topic_id,
                key: row.key,
                title: row.title,
                createdAt: row.created_at
              }
            }
          });
        }
        // Discussions sort by activity rather than creation, so even an old record
        // on the first page cannot establish that the rest of the window was read.
        if (
          (total === undefined ? records.length === pageSize : total > records.length) &&
          (type === 'discussion.created' || oldest >= state.through)
        ) {
          ctx.warn({ message: 'loomio_group_activity_slice_limit', type, limit: pageSize });
        }
      }
      return { events: [...events.values()], updatedState: { instance, groupId, through } };
    }
  })
  .build();

const makeTrigger = (
  key: 'discussion_created' | 'poll_created',
  type: 'discussion.created' | 'poll.created',
  name: string
) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(groupActivity)
    .input(eventSchema.extend({ type: z.literal(type) }))
    .output(outputSchema)
    .eventAttributes(['id', 'groupId', 'topicId'])
    .matches(payload => {
      const result = eventSchema.safeParse(payload);
      return result.success && result.data.type === type;
    })
    .map(async ctx => ({ type, id: ctx.input.id, output: ctx.input.record }))
    .build();

export const discussionCreated = makeTrigger(
  'discussion_created',
  'discussion.created',
  'Discussion Created'
);
export const pollCreated = makeTrigger('poll_created', 'poll.created', 'Poll Created');
