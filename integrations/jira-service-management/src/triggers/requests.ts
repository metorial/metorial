import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { JiraClient } from '../lib/client';
import { spec } from '../spec';

let minute = 60_000;
let overlap = 10 * minute;
let maxPages = 10;
let named = z.object({ name: z.string().nullish() }).nullish();
let person = z
  .object({ accountId: z.string().nullish(), displayName: z.string().nullish() })
  .nullish();
let issueSchema = z.object({
  id: z.string().min(1),
  key: z.string().min(1),
  fields: z.object({
    created: z.string(),
    updated: z.string(),
    summary: z.string().nullish(),
    status: z
      .object({
        name: z.string().nullish(),
        statusCategory: z.object({ key: z.string() }).nullish()
      })
      .nullish(),
    issuetype: named,
    priority: named,
    project: z.object({ key: z.string().nullish() }).nullish(),
    reporter: person,
    assignee: person
  })
});
let outputSchema = z.object({
  issueId: z.string(),
  issueKey: z.string(),
  summary: z.string().optional(),
  status: z.string().optional(),
  statusCategory: z.string().optional(),
  requestIssueType: z.string().optional(),
  priority: z.string().optional(),
  projectKey: z.string().optional(),
  reporterAccountId: z.string().optional(),
  reporterName: z.string().optional(),
  assigneeAccountId: z.string().optional(),
  assigneeName: z.string().optional(),
  created: z.string(),
  updated: z.string()
});
let eventSchema = outputSchema.extend({ kind: z.enum(['created', 'updated']) });
let stateSchema = z.object({
  cloudId: z.string(),
  from: z.number(),
  createdFrom: z.number(),
  seen: z.array(z.tuple([z.string(), z.string()]))
});
let desksSchema = z.object({
  values: z.array(z.object({ projectId: z.union([z.string(), z.number()]) })),
  isLastPage: z.boolean()
});
let searchSchema = z.object({
  issues: z.array(z.unknown()),
  nextPageToken: z.string().nullish()
});

let projectIds = async (client: JiraClient, warn: (message: string) => void) => {
  let ids: string[] = [];
  for (let page = 0; page < maxPages; page++) {
    let response = parseWithServiceError(
      desksSchema,
      await client.getServiceDesks(page * 50, 50),
      'Jira Service Management returned an invalid service desk list.'
    );
    ids.push(...response.values.map(desk => String(desk.projectId)));
    if (response.isLastPage) return ids;
  }
  warn('Only the first 500 service desks are watched.');
  return ids;
};

export let requestEvents = triggerGroup(spec, {
  key: 'requests',
  name: 'Service Requests',
  description: 'Watch service desk requests that are created or updated.',
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      let state =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'The saved Jira Service Management checkpoint is invalid.'
            );
      let cloudId = ctx.auth.cloudId;
      if (state && state.cloudId !== cloudId) {
        throw createApiServiceError('The checkpoint belongs to a different Jira site.');
      }
      let started = Date.now();
      let from = state?.from ?? started - overlap;
      let createdFrom = state?.createdFrom ?? from;
      let previous = new Map(state?.seen);
      let client = new JiraClient(ctx.auth);
      let desks = await projectIds(client, message => ctx.warn(message));
      let found = new Map<string, z.infer<typeof issueSchema>>();
      let nextPageToken: string | undefined;

      if (desks.length) {
        // Relative minutes avoid depending on the account's time zone.
        let jql = `project in (${desks.join(',')}) AND updated >= "-${Math.ceil((started - from) / minute) + 1}m" ORDER BY updated ASC`;
        for (let page = 0; page < maxPages; page++) {
          let response = parseWithServiceError(
            searchSchema,
            await client.searchIssues(
              jql,
              [
                'summary',
                'status',
                'issuetype',
                'priority',
                'project',
                'reporter',
                'assignee',
                'created',
                'updated'
              ],
              100,
              0,
              nextPageToken
            ),
            'Jira returned an invalid issue search page.'
          );
          for (let item of response.issues) {
            let parsed = issueSchema.safeParse(item);
            if (parsed.success) found.set(parsed.data.id, parsed.data);
            else ctx.warn('Skipped a Jira request with unexpected fields.');
          }
          nextPageToken = response.nextPageToken ?? undefined;
          if (!nextPageToken) break;
        }
      }

      let events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      let latest = from;
      for (let { id, key, fields } of found.values()) {
        latest = Math.max(latest, Date.parse(fields.updated) || from);
        // The relative time filter rounds down, so older rows come back after leaving `seen`.
        if (!state || Date.parse(fields.updated) < from || previous.get(id) === fields.updated)
          continue;
        let kind =
          !previous.has(id) && Date.parse(fields.created) >= createdFrom
            ? ('created' as const)
            : ('updated' as const);
        events.push({
          idempotencyKey: kind === 'created' ? `${id}:created` : `${id}:${fields.updated}`,
          payload: {
            kind,
            issueId: id,
            issueKey: key,
            summary: fields.summary ?? undefined,
            status: fields.status?.name ?? undefined,
            statusCategory: fields.status?.statusCategory?.key,
            requestIssueType: fields.issuetype?.name ?? undefined,
            priority: fields.priority?.name ?? undefined,
            projectKey: fields.project?.key ?? undefined,
            reporterAccountId: fields.reporter?.accountId ?? undefined,
            reporterName: fields.reporter?.displayName ?? undefined,
            assigneeAccountId: fields.assignee?.accountId ?? undefined,
            assigneeName: fields.assignee?.displayName ?? undefined,
            created: fields.created,
            updated: fields.updated
          }
        });
      }

      // With pages left over, the next poll continues from the last update read.
      let nextFrom = nextPageToken ? latest : started - overlap;
      if (nextPageToken && nextFrom <= from) {
        // A bulk change larger than one poll would otherwise be read again forever.
        ctx.warn('Too many Jira requests changed at once; some updates were skipped.');
        nextFrom = Math.min(from + 2 * minute, started);
      }
      let seen = new Map(previous);
      for (let [id, issue] of found) seen.set(id, issue.fields.updated);
      return {
        events,
        updatedState: {
          cloudId,
          from: nextFrom,
          createdFrom: nextPageToken ? createdFrom : nextFrom,
          seen: [...seen].filter(([, updated]) => Date.parse(updated) >= nextFrom)
        }
      };
    }
  })
  .routingMatchers(async ctx => [{ cloudId: ctx.auth.cloudId }])
  .build();

let requestTrigger = (kind: 'created' | 'updated', name: string) => {
  let input = outputSchema.extend({ kind: z.literal(kind) });
  return SlateTrigger.create(spec, { key: `request_${kind}`, name })
    .triggerGroup(requestEvents)
    .input(input)
    .output(outputSchema)
    .eventAttributes(['projectKey', 'status', 'priority'])
    .matches(payload => input.safeParse(payload).success)
    .map(async ctx => {
      let { kind: _, ...output } = ctx.input;
      return {
        type: `request.${kind}`,
        id: kind === 'created' ? output.issueId : `${output.issueId}:${output.updated}`,
        output
      };
    })
    .build();
};

export let requestCreated = requestTrigger('created', 'Request Created');
export let requestUpdated = requestTrigger('updated', 'Request Updated');
