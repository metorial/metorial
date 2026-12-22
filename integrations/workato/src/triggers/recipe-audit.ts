import { createHash } from 'node:crypto';
import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { createClient, resolveDataCenter } from '../lib/create-client';
import { spec } from '../spec';

const kinds = [
  'recipe_created',
  'recipe_started',
  'recipe_stopped',
  'recipe_deleted'
] as const;
const kind = z.enum(kinds);
const id = z.number().int().positive();
const output = z.object({
  recipeId: id,
  name: z.string().nullish(),
  workspaceId: id,
  environment: z.string(),
  event: kind,
  occurredAt: z.iso.datetime()
});
const eventSchema = output.extend({ eventId: z.string() });
const rowsSchema = z.object({
  data: z
    .array(
      z.object({
        id,
        timestamp: z.string(),
        event_type: kind,
        workspace: z.object({ id, environment: z.string().min(1) }),
        resource: z.object({ id, name: z.string().nullish(), type: z.literal('Flow') })
      })
    )
    .max(100)
});
const millis = z.number().int().min(1).max(8_640_000_000_000_000);
const checkpoint = z.object({
  dataCenter: z.string(),
  workspaceId: id.optional(),
  through: millis,
  scan: z.object({ end: millis, after: id }).optional()
});
const identity = (token: string, dataCenter: string) => ({
  credential: createHash('sha256')
    .update(JSON.stringify([dataCenter, token]))
    .digest('hex')
});

// https://docs.workato.com/en/workato-api/environment-management#get-activity-audit-log
export const recipeAudit = triggerGroup(spec, {
  key: 'recipe_audit',
  name: 'Recipe Activity',
  description: 'Watch recorded recipe lifecycle changes in the connected Workato environment.',
  eventSchema
})
  .routingMatchers(async ctx => [identity(ctx.auth.token, resolveDataCenter(ctx))])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const { auth, input } = ctx;
      const binding = { dataCenter: resolveDataCenter(ctx) };
      const client = createClient(ctx);
      const read = async (from: number, to: number, after?: number) =>
        parseWithServiceError(
          rowsSchema,
          await client.readRecipeAudit(
            new Date(from).toISOString(),
            new Date(to).toISOString(),
            kinds,
            after
          ),
          'Workato returned an invalid recipe activity page.'
        ).data;
      const now = Date.now();
      if (input.state == null) {
        await read(now - 121_000, now - 120_000);
        return { events: [], updatedState: { ...binding, through: now } };
      }
      const state = parseWithServiceError(
        checkpoint,
        input.state,
        'Invalid Workato audit checkpoint.'
      );
      if (state.dataCenter !== binding.dataCenter)
        throw createApiServiceError(
          'The Workato audit checkpoint belongs to a different data center.'
        );
      const end = state.scan?.end ?? Math.min(now - 120_000, state.through + 3_600_000);
      if (end <= state.through) return { events: [] };
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      let after = state.scan?.after;
      let workspaceId = state.workspaceId;
      for (let page = 0; page < 4; page++) {
        const rows = await read(state.through + 1, end, after);
        const workspace = rows[0]?.workspace.id;
        // A replaced token from another workspace starts a new baseline.
        if (workspace && state.workspaceId && workspace !== state.workspaceId)
          return {
            events: [],
            updatedState: { ...binding, workspaceId: workspace, through: now }
          };
        workspaceId ??= workspace;
        for (const row of rows) {
          if (after !== undefined && row.id >= after)
            throw createApiServiceError('Workato audit pagination did not advance.');
          after = row.id;
          const at = Date.parse(
            row.timestamp.replace(
              /^(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d(?:\.\d+)?) UTC$/,
              '$1T$2Z'
            )
          );
          if (!Number.isFinite(at))
            throw createApiServiceError(
              'Workato returned an invalid recipe activity timestamp.'
            );
          if (at <= state.through || at > end) continue;
          const eventId = JSON.stringify([
            row.workspace.id,
            row.workspace.environment,
            row.id
          ]);
          events.push({
            idempotencyKey: eventId,
            payload: {
              eventId,
              recipeId: row.resource.id,
              name: row.resource.name,
              workspaceId: row.workspace.id,
              environment: row.workspace.environment,
              event: row.event_type,
              occurredAt: new Date(at).toISOString()
            }
          });
        }
        if (rows.length < 100)
          return { events, updatedState: { ...binding, workspaceId, through: end } };
      }
      if (after === undefined)
        throw createApiServiceError('Workato audit pagination did not return a cursor.');
      return { events, updatedState: { ...state, workspaceId, scan: { end, after } } };
    }
  })
  .build();

export const recipeAuditTriggers = kinds.map(event =>
  SlateTrigger.create(spec, {
    key: event,
    name: {
      recipe_created: 'Recipe Created',
      recipe_started: 'Recipe Started',
      recipe_stopped: 'Recipe Stopped',
      recipe_deleted: 'Recipe Deleted'
    }[event],
    description: `Runs when Workato records that a recipe was ${event.slice('recipe_'.length)}.`
  })
    .triggerGroup(recipeAudit)
    .input(eventSchema)
    .output(output)
    .eventAttributes(['recipeId', 'workspaceId', 'environment'])
    .matches(payload => {
      const parsed = eventSchema.safeParse(payload);
      return parsed.success && parsed.data.event === event;
    })
    .map(async ({ input: { eventId, ...output } }) => ({
      type: `recipe.${event.slice('recipe_'.length)}`,
      id: eventId,
      output
    }))
    .build()
);
