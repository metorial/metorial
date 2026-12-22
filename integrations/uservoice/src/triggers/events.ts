import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  seenEntryKey,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

let pageLimit = 10;
let kinds = ['suggestion', 'comment', 'nps_rating'] as const;

let recordSchema = z.looseObject({
  id: z.number().int(),
  title: z.string().nullish(),
  body: z.string().nullish(),
  state: z.string().nullish(),
  rating: z.number().nullish(),
  created_at: z.string().nullish(),
  admin_url: z.string().nullish(),
  links: z.looseObject({}).nullish()
});
let eventSchema = z.object({ kind: z.enum(kinds), record: recordSchema });
let cursorSchema = z.object({
  last: z.number(),
  backlog: z.object({ page: z.number(), top: z.number() }).nullish()
});
let stateSchema = z.object({
  suggestion: cursorSchema,
  comment: cursorSchema,
  nps_rating: cursorSchema
});
let outputSchema = z.object({
  id: z.number(),
  title: z.string().nullable(),
  body: z.string().nullable(),
  state: z.string().nullable(),
  rating: z.number().nullable(),
  createdAt: z.string().nullable(),
  adminUrl: z.string().nullable(),
  links: z.record(z.string(), z.unknown()).nullable()
});

let list = async (
  client: Client,
  kind: (typeof kinds)[number],
  params: { sort: string; perPage: number; page: number }
) => {
  let rows =
    kind === 'suggestion'
      ? (await client.listSuggestions(params)).suggestions
      : kind === 'comment'
        ? (await client.listComments(params)).comments
        : (await client.listNpsRatings(params)).npsRatings;
  return parseWithServiceError(
    z.array(recordSchema),
    rows,
    'UserVoice returned an invalid list of records.'
  );
};

export let feedbackEvents = triggerGroup(spec, {
  key: 'feedback_events',
  name: 'Feedback Events',
  eventSchema
})
  .routingMatchers(async ctx => [{ connection: seenEntryKey(ctx.auth.token) }])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      let state =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'The saved UserVoice checkpoint is invalid.'
            );
      let client = new Client({ ...ctx.auth, legacySubdomain: ctx.config?.subdomain });
      let events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      let next = {} as z.infer<typeof stateSchema>;

      for (let kind of kinds) {
        if (!state) {
          let [newest] = await list(client, kind, { sort: '-id', perPage: 1, page: 1 });
          next[kind] = { last: newest?.id ?? 0 };
          continue;
        }
        let { last, backlog } = state[kind];
        let page = backlog?.page ?? 1;
        let top = backlog?.top ?? last;
        let done = false;
        let previous = Number.POSITIVE_INFINITY;
        for (let read = 0; read < pageLimit && !done; read++, page++) {
          let rows = await list(client, kind, { sort: '-id', perPage: 100, page });
          for (let row of rows) {
            if (row.id > previous) {
              throw createApiServiceError('UserVoice returned records out of order.');
            }
            previous = row.id;
            if (row.id <= last) {
              done = true;
              break;
            }
            top = Math.max(top, row.id);
            if (row.state === 'spam' || row.state === 'deleted') continue;
            events.push({
              payload: { kind, record: row },
              idempotencyKey: `${kind}:${row.id}`
            });
          }
          if (rows.length < 100) done = true;
        }
        next[kind] = done ? { last: top } : { last, backlog: { page, top } };
      }
      return { events, updatedState: next };
    }
  })
  .build();

export let feedbackTriggers = [
  { kind: kinds[0], key: 'suggestion_created', name: 'Suggestion Created' },
  { kind: kinds[1], key: 'comment_created', name: 'Comment Created' },
  { kind: kinds[2], key: 'nps_rating_received', name: 'NPS Rating Received' }
].map(({ kind, key, name }) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(feedbackEvents)
    .input(eventSchema)
    .output(outputSchema)
    .eventAttributes(['id', 'state'])
    .matches(payload => {
      let parsed = eventSchema.safeParse(payload);
      return parsed.success && parsed.data.kind === kind;
    })
    .map(async ({ input }) => ({
      type: `${input.kind}.created`,
      id: String(input.record.id),
      output: {
        id: input.record.id,
        title: input.record.title ?? null,
        body: input.record.body ?? null,
        state: input.record.state ?? null,
        rating: input.record.rating ?? null,
        createdAt: input.record.created_at ?? null,
        adminUrl: input.record.admin_url ?? null,
        links: input.record.links ?? null
      }
    }))
    .build()
);
