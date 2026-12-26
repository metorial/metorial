import { SlateTool } from 'slates';
import { z } from 'zod';
import { LinearClient } from '../lib/client';
import { linearServiceError } from '../lib/errors';
import { spec } from '../spec';

let input = z.object({
  issueId: z.string().describe('Issue ID (UUID or identifier like ENG-123)')
});

let output = z.object({ success: z.boolean() });

let toResult = ({ success }: { success: boolean }, issueId: string, verb: string) => {
  if (!success) {
    throw linearServiceError(`Linear did not confirm the change of issue ${issueId}.`);
  }
  return { output: { success }, message: `${verb} issue **${issueId}**` };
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
  description: `Brings an archived or deleted issue and its sub-issues back to the normal lists. Deleted issues stay in the trash for 30 days.`,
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
    return toResult(result, ctx.input.issueId, 'Unarchived');
  })
  .build();
