import { SlateTool } from 'slates';
import { z } from 'zod';
import { LinearClient } from '../lib/client';
import { issueRowSchema, mapIssueRow } from '../lib/issue-row';
import { spec } from '../spec';

export let getIssueTool = SlateTool.create(spec, {
  name: 'Get Issue',
  key: 'get_issue',
  description: `Retrieves a single Linear issue by ID with full details including sub-issues and comments, up to 250 of each.`,
  tags: {
    readOnly: true
  }
})
  .input(
    z.object({
      issueId: z.string().describe('Issue ID (UUID or identifier like ENG-123)')
    })
  )
  .output(
    issueRowSchema.extend({
      description: z.string().nullable().describe('Markdown description'),
      assigneeEmail: z.string().nullable().describe('Assignee email address'),
      subIssues: z.array(
        z.object({
          issueId: z.string(),
          identifier: z.string(),
          title: z.string(),
          priority: z.number(),
          stateName: z.string(),
          stateType: z.string(),
          stateColor: z.string().nullable(),
          assigneeId: z.string().nullable(),
          assigneeName: z.string().nullable(),
          assigneeAvatarUrl: z.string().nullable()
        })
      ),
      hasMoreSubIssues: z
        .boolean()
        .describe('Whether the issue has more sub-issues than returned'),
      comments: z.array(
        z.object({
          commentId: z.string(),
          body: z.string(),
          authorName: z.string().nullable(),
          authorEmail: z.string().nullable(),
          createdAt: z.string()
        })
      ),
      hasMoreComments: z
        .boolean()
        .describe('Whether the issue has older comments than returned')
    })
  )
  .handleInvocation(async ctx => {
    let client = new LinearClient(ctx.auth.token);
    let issue = await client.getIssue(ctx.input.issueId);

    let output = {
      ...mapIssueRow(issue),
      description: issue.description || null,
      assigneeEmail: issue.assignee?.email || null,
      subIssues: (issue.children?.nodes || []).map((c: any) => ({
        issueId: c.id,
        identifier: c.identifier,
        title: c.title,
        priority: c.priority ?? 0,
        stateName: c.state?.name || '',
        stateType: c.state?.type || '',
        stateColor: c.state?.color || null,
        assigneeId: c.assignee?.id || null,
        assigneeName: c.assignee?.name || null,
        assigneeAvatarUrl: c.assignee?.avatarUrl || null
      })),
      hasMoreSubIssues: issue.children?.pageInfo?.hasNextPage || false,
      comments: (issue.comments?.nodes || []).map((c: any) => ({
        commentId: c.id,
        body: c.body,
        authorName: c.user?.displayName || c.user?.name || null,
        authorEmail: c.user?.email || null,
        createdAt: c.createdAt
      })),
      hasMoreComments: issue.comments?.pageInfo?.hasNextPage || false
    };

    return {
      output,
      message: `Retrieved issue **${issue.identifier}**: ${issue.title} (${issue.state?.name || 'Unknown state'})`
    };
  })
  .build();
