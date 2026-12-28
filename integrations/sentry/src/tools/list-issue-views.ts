import { SlateTool } from 'slates';
import { z } from 'zod';
import { createClient } from '../lib/helpers';
import { optionalBoolean, optionalNumber, optionalString } from '../lib/output';
import { nextCursor } from '../lib/pages';
import { spec } from '../spec';

let strings = (value: unknown) =>
  Array.isArray(value) ? value.filter((one): one is string => typeof one === 'string') : [];

let toView = (view: any) => ({
  viewId: String(view.id),
  name: optionalString(view.name) ?? '',
  query: optionalString(view.query) ?? '',
  sort: optionalString(view.querySort) ?? 'date',
  projectIds: Array.isArray(view.projects)
    ? view.projects.map(Number).filter((id: number) => Number.isSafeInteger(id))
    : [],
  environments: strings(view.environments),
  statsPeriod: optionalString(view.timeFilters?.period),
  start: optionalString(view.timeFilters?.start),
  end: optionalString(view.timeFilters?.end),
  utc: optionalBoolean(view.timeFilters?.utc),
  isStarred: view.starred === true,
  stars: optionalNumber(view.stars),
  createdBy: optionalString(view.createdBy?.name),
  dateCreated: optionalString(view.dateCreated),
  dateUpdated: optionalString(view.dateUpdated),
  lastVisited: optionalString(view.lastVisited)
});

export let listIssueViewsTool = SlateTool.create(spec, {
  name: 'List Issue Views',
  key: 'list_issue_views',
  description: `List the saved issue views of the Sentry organization: the name, search query, projects, environments, time range and sort order of each. Starred views come first.`,
  instructions: [
    'Without createdBy, these are the views of the connected user. Use "others" for the views that other members made',
    'To list the issues of a view, pass its query, sort, projectIds, environments and time range to "List Issues"'
  ],
  tags: {
    readOnly: true
  }
})
  .input(
    z.object({
      createdBy: z
        .enum(['me', 'others'])
        .optional()
        .describe('Whose views to list: of the connected user, or of other members'),
      query: z.string().optional().describe('Only views whose name or search query has this'),
      cursor: z.string().optional().describe('Pagination cursor for fetching next page')
    })
  )
  .output(
    z.object({
      views: z.array(
        z.object({
          viewId: z.string().describe('Unique view ID'),
          name: z.string().describe('View name'),
          query: z.string().describe('Sentry search query of the view'),
          sort: z.string().describe('Sort order, e.g. date, new, freq, user or trends'),
          projectIds: z
            .array(z.number())
            .describe(
              'Numeric project IDs. [-1] means all projects, an empty list the projects of the user'
            ),
          environments: z
            .array(z.string())
            .describe('Environments of the view. An empty list means all'),
          statsPeriod: z.string().optional().describe('Relative time range (e.g. "14d")'),
          start: z.string().optional().describe('Start of an absolute time range'),
          end: z.string().optional().describe('End of an absolute time range'),
          utc: z.boolean().optional().describe('Whether start and end are in UTC'),
          isStarred: z.boolean().describe('Whether the connected user starred the view'),
          stars: z.number().optional().describe('Number of members who starred the view'),
          createdBy: z.string().optional().describe('Name of the member who made the view'),
          dateCreated: z.string().optional().describe('When the view was created'),
          dateUpdated: z.string().optional().describe('When the view was last changed'),
          lastVisited: z
            .string()
            .optional()
            .describe('When the connected user last opened the view in Sentry')
        })
      ),
      nextCursor: z.string().optional().describe('Cursor of the next page, if there is one')
    })
  )
  .handleInvocation(async ctx => {
    let client = createClient(ctx);

    let { data, link } = await client.listIssueViews({
      createdBy: ctx.input.createdBy,
      query: ctx.input.query,
      cursor: ctx.input.cursor
    });

    let views = (Array.isArray(data) ? data : []).map(toView);

    return {
      output: { views, nextCursor: nextCursor(link) },
      message: `Found **${views.length}** issue views.`
    };
  })
  .build();
