import { SlateTool } from 'slates';
import { z } from 'zod';
import { LinearClient } from '../lib/client';
import { detailedInput, issueRowSchema, mapIssueRow } from '../lib/issue-row';
import { spec } from '../spec';

export let searchIssuesTool = SlateTool.create(spec, {
  name: 'Search Issues',
  key: 'search_issues',
  description: `Searches Linear issues using text/vector similarity search. Returns matching issues ranked by relevance.`,
  tags: {
    readOnly: true
  }
})
  .input(
    z.object({
      query: z.string().describe('Search query text'),
      teamId: z.string().optional().describe('Limit search to a specific team'),
      first: z
        .number()
        .optional()
        .describe('Number of results to return (default: 50, max: 250)'),
      after: z.string().optional().describe('Pagination cursor'),
      includeArchived: z.boolean().optional().describe('Include archived issues in results'),
      includeDescription: z
        .boolean()
        .optional()
        .describe('Set to false to leave out the descriptions (default: true)'),
      detailed: detailedInput()
    })
  )
  .output(
    z.object({
      issues: z.array(issueRowSchema),
      hasNextPage: z.boolean(),
      nextCursor: z.string().nullable()
    })
  )
  .handleInvocation(async ctx => {
    let client = new LinearClient(ctx.auth.token);

    let result = await client.searchIssues(ctx.input.query, {
      teamId: ctx.input.teamId,
      first: ctx.input.first,
      after: ctx.input.after,
      includeArchived: ctx.input.includeArchived,
      includeDescription: ctx.input.includeDescription,
      detailed: ctx.input.detailed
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
      message: `Found **${issues.length}** issues matching "${ctx.input.query}"`
    };
  })
  .build();
