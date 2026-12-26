import { SlateTool } from 'slates';
import { z } from 'zod';
import {
  advanceChangeCursor,
  changeFilter,
  decodeChangeCursor,
  encodeChangeCursor,
  toLinearTime
} from '../lib/change-cursor';
import { LinearClient } from '../lib/client';
import { linearServiceError } from '../lib/errors';
import {
  countedIssueRowSchema,
  detailedInput,
  includeCountsInput,
  mapIssueRow
} from '../lib/issue-row';
import { spec } from '../spec';

export let listIssueChangesTool = SlateTool.create(spec, {
  name: 'List Issue Changes',
  key: 'list_issue_changes',
  description: `Lists the issues created or changed since a point in time, oldest change first, including archived and trashed ones. Made for keeping a copy of the issues up to date.`,
  instructions: [
    'Start with "updatedAfter" and pass "nextCursor" as "cursor", with the same filters, until "hasNextPage" is false.',
    'For the next round use the "serverTime" of the first page, less one minute, as "updatedAfter". A cursor misses changes that become visible only after a later one was read. Issues returned twice are harmless.',
    'Not reported: issues that no longer match the filters, that the user lost access to, or that were deleted for good, and background changes for which Linear does not advance "updatedAt". Load everything again from time to time.'
  ],
  tags: {
    readOnly: true
  }
})
  .input(
    z.object({
      updatedAfter: z
        .string()
        .optional()
        .describe(
          'Return issues changed at or after this ISO 8601 time. Required without a cursor.'
        ),
      cursor: z
        .string()
        .optional()
        .describe('The nextCursor of the previous page; replaces updatedAfter'),
      teamIds: z.array(z.string()).optional().describe('Only issues of these teams'),
      projectIds: z.array(z.string()).optional().describe('Only issues of these projects'),
      assigneeId: z.string().optional().describe('Only issues assigned to this user'),
      first: z
        .number()
        .optional()
        .describe('Number of issues to return (default: 50, max: 100)'),
      includeDescription: z
        .boolean()
        .optional()
        .describe('Include the Markdown descriptions (default: false)'),
      detailed: detailedInput(true),
      includeCounts: includeCountsInput
    })
  )
  .output(
    z.object({
      issues: z.array(countedIssueRowSchema),
      hasNextPage: z.boolean(),
      nextCursor: z.string().describe('Position after this page; also set on the last one'),
      serverTime: z
        .string()
        .describe("Linear's clock when this page was requested, for the next round")
    })
  )
  .handleInvocation(async ctx => {
    let {
      updatedAfter,
      cursor: token,
      teamIds,
      projectIds,
      assigneeId,
      first,
      detailed = true
    } = ctx.input;
    if (!token && !updatedAfter) {
      throw linearServiceError('Provide updatedAfter or cursor.');
    }
    let cursor = token
      ? decodeChangeCursor(token)
      : { time: toLinearTime(updatedAfter!), seen: [] };

    let client = new LinearClient(ctx.auth.token);
    let result = await client.listIssueChanges({
      filter: {
        ...changeFilter(cursor),
        ...(teamIds?.length ? { team: { id: { in: teamIds } } } : {}),
        ...(projectIds?.length ? { project: { id: { in: projectIds } } } : {}),
        ...(assigneeId ? { assignee: { id: { eq: assigneeId } } } : {})
      },
      first: first ? Math.min(first, 100) : undefined,
      includeDescription: ctx.input.includeDescription,
      detailed,
      includeCounts: ctx.input.includeCounts
    });

    let issues = result.nodes.map(issue => mapIssueRow(issue, detailed));

    return {
      output: {
        issues,
        hasNextPage: result.hasNextPage,
        nextCursor: encodeChangeCursor(advanceChangeCursor(cursor, result.nodes)),
        serverTime: result.serverTime
      },
      message: `Found **${issues.length}** changed issues${result.hasNextPage ? ' (more available)' : ''}`
    };
  })
  .build();
