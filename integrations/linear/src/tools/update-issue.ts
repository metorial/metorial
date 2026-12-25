import { SlateTool } from 'slates';
import { z } from 'zod';
import { LinearClient } from '../lib/client';
import { linearServiceError } from '../lib/errors';
import { buildIssueUpdate, issueChangeInputs } from '../lib/issue-changes';
import {
  detailedInput,
  issueRowSchema,
  issueSchema,
  mapIssue,
  mapIssueRow
} from '../lib/issue-row';
import { spec } from '../spec';

export let updateIssueTool = SlateTool.create(spec, {
  name: 'Update Issue',
  key: 'update_issue',
  description: `Updates an existing Linear issue. Supports changing title, description, priority, assignee, delegate, workflow state, labels, estimates, due dates, project, milestone, cycle, parent issue, and manual order.`,
  instructions: [
    'Accepts either a UUID or a shorthand identifier like ENG-123.',
    'Only include fields you want to change.',
    'To change several issues in the same way use "Update Issues".'
  ],
  tags: {
    destructive: false,
    readOnly: false
  }
})
  .input(
    z.object({
      issueId: z.string().describe('Issue ID (UUID or identifier like ENG-123)'),
      title: z.string().optional().describe('New title'),
      description: z.string().optional().describe('New Markdown description'),
      ...issueChangeInputs,
      sortOrder: z
        .number()
        .optional()
        .describe(
          'New position in manually sorted lists, lower first. Use a value between those of the two neighbors.'
        ),
      detailed: detailedInput()
    })
  )
  .output(issueSchema)
  .handleInvocation(async ctx => {
    let { issueId, detailed, ...changes } = ctx.input;
    let input = buildIssueUpdate(changes);

    let client = new LinearClient(ctx.auth.token);
    let result = await client.updateIssue(issueId, input, detailed);

    if (!result.success) {
      throw linearServiceError('Failed to update issue');
    }

    let issue = result.issue;

    return {
      output: mapIssue(issue, detailed),
      message: `Updated issue **${issue.identifier}**: ${issue.title}`
    };
  })
  .build();

export let updateIssuesTool = SlateTool.create(spec, {
  name: 'Update Issues',
  key: 'update_issues',
  description: `Applies the same change to up to 50 Linear issues at once: priority, assignee, delegate, workflow state, labels, estimate, due date, project, milestone, cycle, parent issue, or team. Either all issues are changed or none.`,
  instructions: [
    'Needs issue UUIDs; identifiers like ENG-123 are not accepted.',
    'Only include fields you want to change.',
    'Workflow states and cycles belong to a team, so change those only for issues of one team.'
  ],
  tags: {
    destructive: false,
    readOnly: false
  }
})
  .input(
    z.object({
      issueIds: z.array(z.guid()).min(1).max(50).describe('UUIDs of 1 to 50 issues'),
      ...issueChangeInputs,
      detailed: detailedInput()
    })
  )
  .output(
    z.object({
      issues: z
        .array(issueRowSchema)
        .describe('The issues after the change, without descriptions')
    })
  )
  .handleInvocation(async ctx => {
    let { issueIds, detailed, ...changes } = ctx.input;
    let input = buildIssueUpdate(changes);
    if (Object.keys(input).length === 0) {
      throw linearServiceError('Provide at least one field to change.');
    }

    let client = new LinearClient(ctx.auth.token);
    let result = await client.updateIssues([...new Set(issueIds)], input, detailed);

    if (!result.success) {
      throw linearServiceError('Failed to update issues');
    }

    let issues = result.issues.map((issue: any) => mapIssueRow(issue, detailed));

    return {
      output: { issues },
      message: `Updated **${issues.length}** issues: ${issues.map((issue: any) => issue.identifier).join(', ')}`
    };
  })
  .build();
