import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

// The provider may reject a limit of 100, so read the same slice as two pages.
const pageSize = 50;
const maxPages = 2;
const lagMs = 120_000;
const id = z.string().min(1).max(256);
const stamp = z.string().refine(value => Number.isFinite(Date.parse(value)));
const cursor = z.string().min(1).max(4096);
const workspaceId = z.string().regex(/^[A-Za-z0-9._~-]{5,34}$/);
const selectionSchema = z.object({
  workspaceId: workspaceId.describe(
    'Workspace to watch. Choose a workspace or use its ID from list_workspaces.'
  )
});
const outputSchema = z.object({
  muralId: id,
  workspaceId,
  roomId: id.optional(),
  title: z.string(),
  createdOn: stamp,
  updatedOn: stamp
});
const eventSchema = z.object({
  type: z.enum(['mural.created', 'mural.updated']),
  id: z.string(),
  mural: outputSchema
});
const stateSchema = z.object({ workspaceId, through: z.number().int().nonnegative() });
const pageSchema = z.object({
  value: z.array(outputSchema.omit({ muralId: true }).extend({ id })).max(pageSize),
  next: cursor.optional()
});
const optionsPageSchema = z.object({
  value: z.array(z.object({ id: workspaceId, name: z.string() })).max(pageSize),
  next: cursor.optional()
});

export const muralActivity = triggerGroup(spec, {
  key: 'mural_activity',
  name: 'Mural Activity',
  description: 'Watch new murals and recent mural updates in a workspace.',
  selectionSchema,
  eventSchema
})
  .selectionOptions({
    workspaceId: {
      list: async ctx => {
        const token = parseWithServiceError(
          cursor.nullish(),
          ctx.input.pageToken,
          'Invalid Mural workspace page token.'
        );
        const page = parseWithServiceError(
          optionsPageSchema,
          await new Client(ctx.auth).listWorkspaces(pageSize, token ?? undefined),
          'Mural returned an invalid workspace page.'
        );
        if (page.next && page.next === token) {
          throw createApiServiceError('Mural repeated the workspace page token.');
        }
        return {
          options: page.value.map(row => ({ value: row.id, label: row.name })),
          nextPageToken: page.next ?? null
        };
      }
    }
  })
  .routingMatchers(async ctx => {
    const user = parseWithServiceError(
      z.object({ id }),
      await new Client(ctx.auth).getCurrentUser(),
      'Mural did not identify the connected user.'
    );
    return [{ userId: user.id }];
  })
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const { workspaceId: selected } = parseWithServiceError(
        selectionSchema,
        ctx.input.selection,
        'Select a Mural workspace to watch.'
      );
      const client = new Client(ctx.auth);
      if (ctx.input.state == null) {
        return { events: [], updatedState: { workspaceId: selected, through: Date.now() } };
      }
      const state = parseWithServiceError(
        stateSchema,
        ctx.input.state,
        'Mural has an invalid activity checkpoint.'
      );
      if (state.workspaceId !== selected) {
        throw createApiServiceError('The Mural checkpoint belongs to a different workspace.');
      }
      const through = Date.now() - lagMs;
      if (through <= state.through) return { events: [] };
      const events = new Map<
        string,
        { payload: z.infer<typeof eventSchema>; idempotencyKey: string }
      >();
      for (const kind of ['created', 'updated'] as const) {
        const type = kind === 'created' ? 'mural.created' : 'mural.updated';
        const sortBy = kind === 'created' ? 'lastCreated' : 'lastModified';
        const murals: z.infer<typeof pageSchema>['value'] = [];
        let next: string | undefined;
        for (let number = 0; number < maxPages; number++) {
          const page = parseWithServiceError(
            pageSchema,
            await client.listMuralsInWorkspace(selected, { limit: pageSize, sortBy, next }),
            'Mural returned an invalid activity page.'
          );
          murals.push(...page.value);
          next = page.next;
          if (!next) break;
        }
        let oldest = Number.POSITIVE_INFINITY;
        for (const { id: muralId, ...mural } of murals) {
          if (mural.workspaceId !== selected) {
            throw createApiServiceError('Mural returned a canvas from a different workspace.');
          }
          const created = Date.parse(mural.createdOn);
          const modified = Date.parse(mural.updatedOn);
          const occurred = kind === 'created' ? created : modified;
          oldest = Math.min(oldest, occurred);
          if (occurred < state.through || occurred >= through) continue;
          if (kind === 'updated' && modified <= created) continue;
          const key = `${type}:${muralId}${kind === 'updated' ? `:${modified}` : ''}`;
          events.set(key, {
            idempotencyKey: key,
            payload: { type, id: key, mural: { muralId, ...mural } }
          });
        }
        // Mural cursors can expire; follow them only within this poll, up to a bounded slice.
        if (next && oldest >= state.through) {
          ctx.warn({
            message: 'mural_activity_slice_limit',
            sortBy,
            limit: pageSize * maxPages
          });
        }
      }
      return {
        events: [...events.values()],
        updatedState: { workspaceId: selected, through }
      };
    }
  })
  .build();

const makeTrigger = (
  key: 'mural_created' | 'mural_updated',
  type: 'mural.created' | 'mural.updated',
  name: string
) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(muralActivity)
    .input(eventSchema.extend({ type: z.literal(type) }))
    .output(outputSchema)
    .eventAttributes(['muralId', 'workspaceId', 'roomId'])
    .matches(payload => {
      const result = eventSchema.safeParse(payload);
      return result.success && result.data.type === type;
    })
    .map(async ctx => ({ type, id: ctx.input.id, output: ctx.input.mural }))
    .build();

export const muralCreated = makeTrigger('mural_created', 'mural.created', 'Mural Created');
export const muralUpdated = makeTrigger('mural_updated', 'mural.updated', 'Mural Updated');
