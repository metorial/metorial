import { SlateTool } from 'slates';
import { z } from 'zod';
import { attachmentRowSchema, mapAttachmentRow } from '../lib/attachment-row';
import { LinearClient } from '../lib/client';
import { detailedInput, issueSchema, mapIssue } from '../lib/issue-row';
import { spec } from '../spec';

export let getIssueTool = SlateTool.create(spec, {
  name: 'Get Issue',
  key: 'get_issue',
  description: `Retrieves a single Linear issue by ID with full details including sub-issues and the newest 50 comments. Use "List Comments" for all comments, their authors, and threads. With "detailed" it also returns the attached links.`,
  tags: {
    readOnly: true
  }
})
  .input(
    z.object({
      issueId: z.string().describe('Issue ID (UUID or identifier like ENG-123)'),
      detailed: detailedInput()
    })
  )
  .output(
    issueSchema.extend({
      assigneeEmail: z.string().nullable(),
      stateType: z.string(),
      creatorId: z.string().nullable(),
      creatorName: z.string().nullable(),
      cycleId: z.string().nullable(),
      cycleName: z.string().nullable(),
      parentId: z.string().nullable(),
      parentIdentifier: z.string().nullable(),
      completedAt: z.string().nullable(),
      canceledAt: z.string().nullable(),
      archivedAt: z.string().nullable(),
      subIssues: z
        .array(
          z.object({
            issueId: z.string(),
            identifier: z.string(),
            title: z.string(),
            priority: z.number(),
            stateName: z.string(),
            assigneeName: z.string().nullable(),
            stateType: z.string().optional(),
            stateColor: z.string().optional(),
            assigneeId: z.string().nullable().optional(),
            assigneeAvatarUrl: z.string().nullable().optional()
          })
        )
        .describe('Up to 50, or 250 with detailed'),
      hasMoreSubIssues: z.boolean(),
      comments: z.array(
        z.object({
          commentId: z.string(),
          body: z.string(),
          authorName: z.string().nullable(),
          authorEmail: z.string().nullable(),
          createdAt: z.string()
        })
      ),
      hasMoreComments: z.boolean(),
      attachments: z.array(attachmentRowSchema).optional().describe('Links, with detailed'),
      hasMoreAttachments: z.boolean().optional()
    })
  )
  .handleInvocation(async ctx => {
    let client = new LinearClient(ctx.auth.token);
    let { issueId, detailed } = ctx.input;
    let issue = await client.getIssue(issueId, detailed);

    let output = {
      ...mapIssue(issue, detailed),
      assigneeEmail: issue.assignee?.email || null,
      stateType: issue.state?.type || '',
      creatorId: issue.creator?.id || null,
      creatorName: issue.creator?.name || null,
      cycleId: issue.cycle?.id || null,
      cycleName: issue.cycle?.name || null,
      parentId: issue.parent?.id || null,
      parentIdentifier: issue.parent?.identifier || null,
      completedAt: issue.completedAt || null,
      canceledAt: issue.canceledAt || null,
      archivedAt: issue.archivedAt || null,
      subIssues: (issue.children?.nodes || []).map((c: any) => ({
        issueId: c.id,
        identifier: c.identifier,
        title: c.title,
        priority: c.priority ?? 0,
        stateName: c.state?.name || '',
        assigneeName: c.assignee?.name || null,
        ...(detailed
          ? {
              stateType: c.state?.type || '',
              stateColor: c.state?.color || '',
              assigneeId: c.assignee?.id || null,
              assigneeAvatarUrl: c.assignee?.avatarUrl || null
            }
          : {})
      })),
      hasMoreSubIssues: issue.children?.pageInfo?.hasNextPage || false,
      comments: (issue.comments?.nodes || []).map((c: any) => ({
        commentId: c.id,
        body: c.body,
        authorName: c.user?.displayName || c.user?.name || null,
        authorEmail: c.user?.email || null,
        createdAt: c.createdAt
      })),
      hasMoreComments: issue.comments?.pageInfo?.hasNextPage || false,
      ...(issue.attachments
        ? {
            attachments: issue.attachments.nodes.map(mapAttachmentRow),
            hasMoreAttachments: issue.attachments.pageInfo.hasNextPage
          }
        : {})
    };

    return {
      output,
      message: `Retrieved issue **${issue.identifier}**: ${issue.title} (${issue.state?.name || 'Unknown state'})`
    };
  })
  .build();
