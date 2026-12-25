import { SlateTool } from 'slates';
import { z } from 'zod';
import { LinearClient } from '../lib/client';
import { linearServiceError } from '../lib/errors';
import { issueRowSchema, mapIssueRow } from '../lib/issue-row';
import { spec } from '../spec';

let input = z.object({
  issueId: z.string().describe('Issue ID (UUID or identifier like ENG-123)')
});

let output = z.object({
  success: z.boolean(),
  issue: issueRowSchema.nullable().describe('The issue afterwards, when Linear returns it')
});

let toResult = (result: any, issueId: string, verb: string) => {
  if (!result.success) {
    throw linearServiceError(`Linear did not confirm the change of issue ${issueId}.`);
  }
  return {
    output: { success: true, issue: result.issue ? mapIssueRow(result.issue) : null },
    message: `${verb} issue **${result.issue?.identifier ?? issueId}**`
  };
};

export let archiveIssueTool = SlateTool.create(spec, {
  name: 'Archive Issue',
  key: 'archive_issue',
  description: `Archives an issue and its sub-issues. They keep all their data, disappear from the normal lists, and can be brought back with "Unarchive Issue".`,
  tags: {
    destructive: false,
    readOnly: false
  }
})
  .input(input)
  .output(output)
  .handleInvocation(async ctx => {
    let client = new LinearClient(ctx.auth.token);
    let result = await client.archiveIssue(ctx.input.issueId);
    return toResult(result, ctx.input.issueId, 'Archived');
  })
  .build();

export let unarchiveIssueTool = SlateTool.create(spec, {
  name: 'Unarchive Issue',
  key: 'unarchive_issue',
  description: `Brings an archived issue and its sub-issues back to the normal lists.`,
  tags: {
    destructive: false,
    readOnly: false
  }
})
  .input(input)
  .output(output)
  .handleInvocation(async ctx => {
    let client = new LinearClient(ctx.auth.token);
    let result = await client.unarchiveIssue(ctx.input.issueId);
    return toResult(result, ctx.input.issueId, 'Unarchived');
  })
  .build();

export let restoreIssueTool = SlateTool.create(spec, {
  name: 'Restore Issue',
  key: 'restore_issue',
  description: `Takes an issue and its sub-issues out of the trash, undoing "Delete Issue". Possible for 30 days after the deletion.`,
  tags: {
    destructive: false,
    readOnly: false
  }
})
  .input(input)
  .output(output)
  .handleInvocation(async ctx => {
    let client = new LinearClient(ctx.auth.token);
    // Linear has one mutation for both: a trashed issue is an archived one with a mark.
    let result = await client.unarchiveIssue(ctx.input.issueId);
    return toResult(result, ctx.input.issueId, 'Restored');
  })
  .build();
