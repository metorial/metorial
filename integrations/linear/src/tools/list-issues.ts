import { SlateTool } from 'slates';
import { z } from 'zod';
import { LinearClient } from '../lib/client';
import { buildIssueFilter, issueFilterInputs } from '../lib/issue-filter';
import {
  countedIssueRowSchema,
  detailedInput,
  includeCountsInput,
  mapIssueRow
} from '../lib/issue-row';
import { spec } from '../spec';

export let listIssuesTool = SlateTool.create(spec, {
  name: 'List Issues',
  key: 'list_issues',
  description: `Lists issues from Linear with optional filtering by team, assignee, project, cycle, workflow state or its type, label, priority, due date, and text. Returns paginated results.`,
  instructions: [
    'Use cursor-based pagination with the "after" parameter and the returned "nextCursor" value.',
    'Combine multiple filters to narrow results — all filters are applied with AND logic. Lists of values match any of them.'
  ],
  tags: {
    readOnly: true
  }
})
  .input(
    z.object({
      teamId: z.string().optional().describe('Filter by team ID'),
      assigneeId: z.string().optional().describe('Filter by assignee user ID'),
      projectId: z.string().optional().describe('Filter by project ID'),
      cycleId: z.string().optional().describe('Filter by cycle ID'),
      stateId: z.string().optional().describe('Filter by workflow state ID'),
      ...issueFilterInputs,
      orderBy: z
        .enum(['createdAt', 'updatedAt'])
        .optional()
        .describe('Newest first by creation (default) or by last update'),
      first: z
        .number()
        .optional()
        .describe('Number of issues to return (default: 50, max: 250)'),
      after: z.string().optional().describe('Pagination cursor from previous response'),
      includeArchived: z.boolean().optional().describe('Include archived issues'),
      includeDescription: z
        .boolean()
        .optional()
        .describe('Set to false to leave out the descriptions (default: true)'),
      detailed: detailedInput(),
      includeCounts: includeCountsInput
    })
  )
  .output(
    z.object({
      issues: z.array(countedIssueRowSchema),
      hasNextPage: z.boolean(),
      nextCursor: z.string().nullable()
    })
  )
  .handleInvocation(async ctx => {
    let client = new LinearClient(ctx.auth.token);

    let result = await client.listIssues({
      teamId: ctx.input.teamId,
      assigneeId: ctx.input.assigneeId,
      projectId: ctx.input.projectId,
      cycleId: ctx.input.cycleId,
      stateId: ctx.input.stateId,
      first: ctx.input.first,
      after: ctx.input.after,
      includeArchived: ctx.input.includeArchived,
      includeDescription: ctx.input.includeDescription,
      detailed: ctx.input.detailed,
      includeCounts: ctx.input.includeCounts,
      orderBy: ctx.input.orderBy,
      filter: buildIssueFilter(ctx.input)
    });

    let issues = (result.nodes || []).map((issue: any) =>
      mapIssueRow(issue, ctx.input.detailed)
    );

    return {
      output: {
        issues,
        hasNextPage: result.pageInfo?.hasNextPage || false,
        nextCursor: result.pageInfo?.endCursor || null
      },
      message: `Found **${issues.length}** issues${result.pageInfo?.hasNextPage ? ' (more available)' : ''}`
    };
  })
  .build();
