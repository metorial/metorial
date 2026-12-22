import {
  assertNewPageToken,
  createApiServiceError,
  parseWithServiceError,
  pruneSeenEntries,
  SlateTrigger,
  seenEntrySchema,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client, getAuthorization } from '../lib/client';
import { spec } from '../spec';

let overlap = 15 * 60 * 1000;
let maxPages = 20;
let maxLookback = 24 * 60 * 60 * 1000;
let orderSlack = 60 * 60 * 1000;
let accountId = z.string().regex(/^[1-9]\d*$/);
let selectionSchema = z.object({
  accountId: accountId.describe('Basecamp account ID. Use list_accounts to find your account.')
});
let stateSchema = z.object({
  accountId,
  startedAt: z.number().finite(),
  through: z.number().finite(),
  seen: z.array(seenEntrySchema)
});
let timestamp = z.string().refine(value => Number.isFinite(Date.parse(value)));
let timelineSchema = z
  .object({ id: z.number().int(), kind: z.string(), created_at: timestamp })
  .passthrough();
let eventSchema = z.object({
  accountId,
  activity: timelineSchema.extend({
    kind: z.enum(['todo_created', 'todo_completed']),
    title: z.string(),
    app_url: z.string().optional(),
    parent_recording_id: z.number().int().optional(),
    bucket: z.object({ id: z.number().int(), name: z.string() }).passthrough()
  })
});
let outputSchema = z.object({
  accountId,
  projectId: z.string(),
  projectName: z.string(),
  title: z.string(),
  occurredAt: timestamp,
  url: z.string().optional(),
  activity: eventSchema.shape.activity
});

export let todoActivity = triggerGroup(spec, {
  key: 'todo_activity',
  name: 'To-do Activity',
  eventSchema,
  selectionSchema
})
  .selectionOptions({
    accountId: {
      list: async ctx => {
        parseWithServiceError(
          z.null(),
          ctx.input.pageToken,
          'Invalid Basecamp account page token.'
        );
        let query = ctx.input.query?.trim().toLowerCase();
        let { accounts } = await getAuthorization(ctx.auth.token);
        return {
          options: accounts
            .filter(account => account.product === 'bc3')
            .filter(
              account =>
                !query ||
                account.name.toLowerCase().includes(query) ||
                String(account.id) === query
            )
            .map(account => ({ value: String(account.id), label: account.name })),
          nextPageToken: null
        };
      }
    }
  })
  .routingMatchers(async ctx => [
    { identityId: String((await getAuthorization(ctx.auth.token)).identity.id) }
  ])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      let selection = parseWithServiceError(
        selectionSchema,
        ctx.input.selection,
        'Choose a Basecamp account to watch.'
      );
      let { accountId } = selection;
      let now = Date.now();
      let previous =
        ctx.input.state === null
          ? null
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'The saved Basecamp timeline checkpoint is invalid.'
            );
      if (!previous || previous.accountId !== accountId) {
        let { accounts } = await getAuthorization(ctx.auth.token);
        if (
          !accounts.some(
            account => account.product === 'bc3' && String(account.id) === accountId
          )
        ) {
          throw createApiServiceError(
            'The connected user cannot access the selected Basecamp account.'
          );
        }
        return {
          events: [],
          updatedState: { accountId, startedAt: now, through: now, seen: [] }
        };
      }

      // Bounded so that a long outage cannot grow the window past the page limit forever.
      let cutoff = Math.max(previous.startedAt, previous.through - overlap, now - maxLookback);
      let client = new Client({ token: ctx.auth.token, accountId });
      let seen = new Map(previous.seen.map(entry => [entry.key, entry]));
      let events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      let visited = new Set<string>();
      let next: string | undefined;
      for (let page = 0; page < maxPages; page++) {
        let response = await client.listTimeline(next);
        let rows = parseWithServiceError(
          z.array(timelineSchema),
          response.data,
          'Basecamp returned an invalid activity page.'
        );
        for (let activity of rows) {
          let at = Date.parse(activity.created_at);
          if (at < cutoff || at <= previous.startedAt || at > now) continue;
          if (activity.kind !== 'todo_created' && activity.kind !== 'todo_completed') continue;
          let idempotencyKey = `${accountId}:${activity.id}`;
          if (seen.has(idempotencyKey)) continue;
          let payload = parseWithServiceError(
            eventSchema,
            { accountId, activity },
            'Basecamp returned invalid to-do activity.'
          );
          seen.set(idempotencyKey, { key: idempotencyKey, at });
          events.push({ payload, idempotencyKey });
        }
        next = response.next;
        // The timeline is only roughly newest first, so a page ends the scan only when
        // every row is well past the window. The account history is far longer than that.
        let pastWindow =
          rows.length > 0 &&
          rows.every(row => Date.parse(row.created_at) < cutoff - orderSlack);
        if (!next || pastWindow) {
          return {
            events: events.sort(
              (a, b) =>
                Date.parse(a.payload.activity.created_at) -
                Date.parse(b.payload.activity.created_at)
            ),
            updatedState: {
              ...previous,
              through: now,
              seen: pruneSeenEntries(seen.values(), {
                cutoff: now - overlap,
                maxEntries: 2500,
                onOverflow: () => ctx.warn('basecamp_timeline_dedup_limit')
              })
            }
          };
        }
        assertNewPageToken(visited, next, () =>
          createApiServiceError('Basecamp repeated a timeline pagination link.')
        );
      }
      ctx.warn('basecamp_timeline_page_limit');
      throw createApiServiceError(
        'Basecamp timeline activity exceeded its polling page limit.'
      );
    }
  })
  .build();

let todoTrigger = (key: 'todo_created' | 'todo_completed', name: string) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(todoActivity)
    .input(eventSchema)
    .output(outputSchema)
    .eventAttributes(['accountId', 'projectId'])
    .matches(payload => {
      let event = eventSchema.safeParse(payload);
      return event.success && event.data.activity.kind === key;
    })
    .map(async ({ input: { accountId, activity } }) => ({
      type: key === 'todo_created' ? 'todo.created' : 'todo.completed',
      id: `${accountId}:${activity.id}`,
      output: {
        accountId,
        projectId: String(activity.bucket.id),
        projectName: activity.bucket.name,
        title: activity.title,
        occurredAt: activity.created_at,
        url: activity.app_url,
        activity
      }
    }))
    .build();

export let todoCreated = todoTrigger('todo_created', 'To-do Created');
export let todoCompleted = todoTrigger('todo_completed', 'To-do Completed');
