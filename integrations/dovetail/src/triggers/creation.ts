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
const indexLagMs = 120_000;
const maxWindowMs = 86_400_000;
const time = z.number().int().min(0).max(8.64e15);
const cursor = z.string().min(1).max(4096);
const stateSchema = z.object({
  workspace: z.string().min(1),
  from: time,
  scan: z.object({ until: time, cursors: z.array(cursor).min(1).max(16) }).optional()
});
const id = z.string().min(1).max(256);
const outputSchema = z.object({
  id,
  title: z.string(),
  createdAt: z.string(),
  projectId: id.nullable(),
  folderId: id.nullable()
});

const workspace = async (client: Client) =>
  parseWithServiceError(
    z.object({ subdomain: z.string().min(1) }),
    await client.getTokenInfo(),
    'Dovetail did not return the token workspace.'
  ).subdomain;

const makeCreation = (
  kind: 'data' | 'doc',
  groupKey: string,
  groupName: string,
  name: string
) => {
  const type = `${kind}.created`;
  const input = z.object({
    type: z.literal(type),
    id: z.string().min(1),
    record: outputSchema
  });
  const pageSchema = z.object({
    data: z
      .array(
        z.object({
          id,
          title: z.string(),
          created_at: z.string().refine(value => Number.isFinite(Date.parse(value))),
          project: z.object({ id }).nullish(),
          folder: z.object({ id }).nullable(),
          deleted: kind === 'data' ? z.boolean() : z.boolean().optional()
        })
      )
      .max(pageSize),
    page: z.object({ has_more: z.boolean(), next_cursor: cursor.nullable() })
  });
  const group = triggerGroup(spec, {
    key: groupKey,
    name: groupName,
    description: `Watch new ${kind === 'data' ? 'research data entries' : 'documents'} in your Dovetail workspace.`,
    eventSchema: input
  })
    .routingMatchers(async ctx => [{ workspace: await workspace(new Client(ctx.auth)) }])
    .polling({
      intervalSeconds: 900,
      pollEvents: async ctx => {
        const client = new Client(ctx.auth);
        const identity = await workspace(client);
        if (ctx.input.state == null) {
          return { events: [], updatedState: { workspace: identity, from: Date.now() } };
        }
        const state = parseWithServiceError(
          stateSchema,
          ctx.input.state,
          'Dovetail has an invalid creation checkpoint.'
        );
        if (identity !== state.workspace) {
          throw createApiServiceError(
            'The Dovetail checkpoint belongs to a different workspace.'
          );
        }
        const until =
          state.scan?.until ?? Math.min(Date.now() - indexLagMs, state.from + maxWindowMs);
        if (state.scan && (until <= state.from || until > state.from + maxWindowMs)) {
          throw createApiServiceError('Dovetail has an invalid creation scan window.');
        }
        if (until <= state.from) return { events: [] };
        const previousCursors = state.scan?.cursors ?? [];
        const query = {
          limit: pageSize,
          startCursor: previousCursors.at(-1),
          sort: 'created_at:asc',
          createdAtOrAfter: new Date(state.from).toISOString(),
          createdBefore: new Date(until).toISOString()
        };
        const { data, page } = parseWithServiceError(
          pageSchema,
          await (kind === 'data' ? client.listData(query) : client.listDocs(query)),
          'Dovetail returned an invalid creation page.'
        );
        const next = page.next_cursor;
        if (page.has_more !== (next !== null) || (next && previousCursors.includes(next))) {
          throw createApiServiceError(
            'Dovetail returned a missing or repeated creation cursor.'
          );
        }
        const events = new Map<
          string,
          { payload: z.infer<typeof input>; idempotencyKey: string }
        >();
        for (const row of data) {
          const created = Date.parse(row.created_at);
          if (created < state.from || created >= until || row.deleted) continue;
          const key = `${type}:${row.id}`;
          events.set(key, {
            idempotencyKey: key,
            payload: {
              type,
              id: key,
              record: {
                id: row.id,
                title: row.title,
                createdAt: row.created_at,
                projectId: row.project?.id ?? null,
                folderId: row.folder?.id ?? null
              }
            }
          });
        }
        return {
          events: [...events.values()],
          updatedState: next
            ? { ...state, scan: { until, cursors: [...previousCursors, next].slice(-16) } }
            : { workspace: identity, from: until }
        };
      }
    })
    .build();
  const trigger = SlateTrigger.create(spec, { key: `${kind}_created`, name })
    .triggerGroup(group)
    .input(input)
    .output(outputSchema)
    .eventAttributes(['id', 'projectId', 'folderId'])
    .matches(payload => input.safeParse(payload).success)
    .map(async ctx => ({ type, id: ctx.input.id, output: ctx.input.record }))
    .build();
  return { group, trigger };
};

export const dataCreation = makeCreation(
  'data',
  'research_data',
  'Research Data',
  'Research Data Created'
);
export const docCreation = makeCreation('doc', 'documents', 'Documents', 'Document Created');
