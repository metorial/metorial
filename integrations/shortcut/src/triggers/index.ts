import {
  createApiServiceError,
  parseWithServiceError,
  pruneSeenEntries,
  SlateTrigger,
  seenEntrySchema,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

let overlap = 15 * 60 * 1000;
let catchUp = 4 * 60 * 60 * 1000;
let resultLimit = 250;
let maxRequests = 16;
let timestamp = z.string().refine(value => Number.isFinite(Date.parse(value)));
let storyType = z.enum(['feature', 'bug', 'chore']);
let workSchema = z
  .object({
    field: z.enum(['created', 'updated']),
    from: z.number().int(),
    to: z.number().int(),
    partition: z.object({ storyType, archived: z.boolean() }).optional()
  })
  .refine(window => window.from < window.to);
let pendingSchema = z.object({
  until: z.number().int(),
  work: z.array(workSchema).min(1).max(64)
});
let stateSchema = z.object({
  startedAt: z.number().int(),
  through: z.number().int(),
  seen: z.array(seenEntrySchema),
  pending: pendingSchema.optional()
});
let storySchema = z.object({
  id: z.number().int().positive(),
  name: z.string(),
  app_url: z.string(),
  story_type: storyType,
  workflow_state_id: z.number().int().optional(),
  created_at: timestamp,
  updated_at: timestamp
});
// StorySlim documents updated_at as "Date or null".
// https://developer.shortcut.com/api/rest/v3#StorySlim
let storyRowSchema = storySchema.extend({ updated_at: timestamp.nullish() });
let eventSchema = z.object({
  id: z.string(),
  type: z.enum(['story.created', 'story.updated']),
  observedAt: timestamp,
  story: storySchema
});
let outputSchema = z.object({
  storyId: storySchema.shape.id,
  name: z.string(),
  url: z.string(),
  storyType: storySchema.shape.story_type,
  workflowStateId: storySchema.shape.workflow_state_id,
  createdAt: timestamp,
  updatedAt: timestamp,
  observedAt: timestamp
});

export let storyEvents = triggerGroup(spec, {
  key: 'story_events',
  name: 'Story Events',
  eventSchema
})
  .routingMatchers(async ctx => {
    let profile = await new Client(ctx.auth).getCurrentMember();
    let member = parseWithServiceError(
      z.object({ id: z.string().min(1), workspace2: z.object({ id: z.string().min(1) }) }),
      profile,
      'Shortcut did not return the connected member and workspace identity.'
    );
    return [{ memberId: member.id, workspaceId: member.workspace2.id }];
  })
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      let now = Date.now();
      if (ctx.input.state === null) {
        return { events: [], updatedState: { startedAt: now, through: now, seen: [] } };
      }
      let state = parseWithServiceError(
        stateSchema,
        ctx.input.state,
        'The saved Shortcut checkpoint is invalid.'
      );
      if (!state.pending && now <= state.through) return { events: [] };
      let until = state.pending?.until ?? Math.min(now, state.through + catchUp);
      let from = Math.max(state.startedAt, state.through - overlap);
      let work: z.infer<typeof workSchema>[] = state.pending?.work ?? [
        { field: 'created', from, to: until },
        { field: 'updated', from, to: until }
      ];
      let client = new Client(ctx.auth);
      let seen = new Map(state.seen.map(entry => [entry.key, entry]));
      let events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      for (let requests = 0; requests < maxRequests; requests++) {
        let window = work.shift();
        if (!window) break;
        let rows = parseWithServiceError(
          z.array(z.unknown()),
          await client.queryStoryWindow(
            window.field,
            new Date(window.from).toISOString(),
            new Date(window.to).toISOString(),
            window.partition
          ),
          'Shortcut returned an invalid story query response.'
        );
        if (rows.length >= resultLimit) {
          // Query Stories has no cursor/total. Requery dense ranges at whole-second boundaries.
          let midpoint = Math.max(
            (Math.floor(window.from / 1000) + 1) * 1000,
            Math.floor((window.from + (window.to - window.from) / 2) / 1000) * 1000
          );
          if (midpoint > window.from && midpoint < window.to) {
            work.unshift({ ...window, to: midpoint }, { ...window, from: midpoint });
          } else if (!window.partition) {
            work.unshift(
              ...storyType.options.flatMap(storyType =>
                [false, true].map(archived => ({
                  ...window,
                  partition: { storyType, archived }
                }))
              )
            );
          } else {
            ctx.warn('shortcut_story_query_result_limit');
            throw createApiServiceError(
              'A single Shortcut story query partition exceeded its polling result limit.'
            );
          }
          continue;
        }
        for (let row of parseWithServiceError(
          z.array(storyRowSchema),
          rows,
          'Shortcut returned invalid story records.'
        )) {
          let story = { ...row, updated_at: row.updated_at ?? row.created_at };
          let created = Date.parse(story.created_at);
          let updated = Date.parse(story.updated_at);
          let at = window.field === 'created' ? created : updated;
          const type = window.field === 'created' ? 'story.created' : 'story.updated';
          if (
            at <= state.startedAt ||
            at < window.from ||
            at >= window.to ||
            (type === 'story.updated' && updated <= created)
          )
            continue;
          let id = `${type}:${story.id}:${at}`;
          if (seen.has(id)) continue;
          seen.set(id, { key: id, at });
          events.push({
            payload: { id, type, story, observedAt: new Date(at).toISOString() },
            idempotencyKey: id
          });
        }
      }
      let through = work.length === 0 ? until : state.through;
      return {
        events: events.sort((a, b) =>
          a.payload.observedAt.localeCompare(b.payload.observedAt)
        ),
        updatedState: {
          startedAt: state.startedAt,
          through,
          pending: work.length > 0 ? { until, work } : undefined,
          seen: pruneSeenEntries(seen.values(), {
            cutoff: through - overlap,
            maxEntries: 8000,
            onOverflow: () => ctx.warn('shortcut_story_poll_dedup_limit')
          })
        }
      };
    }
  })
  .build();

let storyTrigger = (
  key: 'story_created' | 'story_updated',
  name: string,
  type: 'story.created' | 'story.updated'
) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(storyEvents)
    .input(eventSchema)
    .output(outputSchema)
    .eventAttributes(['storyId', 'storyType', 'workflowStateId'])
    .matches(payload => {
      let event = eventSchema.safeParse(payload);
      return event.success && event.data.type === type;
    })
    .map(async ({ input: { id, type, story, observedAt } }) => ({
      id,
      type,
      output: {
        storyId: story.id,
        name: story.name,
        url: story.app_url,
        storyType: story.story_type,
        workflowStateId: story.workflow_state_id,
        createdAt: story.created_at,
        updatedAt: story.updated_at,
        observedAt
      }
    }))
    .build();

export let storyCreated = storyTrigger('story_created', 'Story Created', 'story.created');
export let storyUpdated = storyTrigger('story_updated', 'Story Updated', 'story.updated');
