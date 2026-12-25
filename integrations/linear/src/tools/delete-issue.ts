import { SlateTool } from 'slates';
import { z } from 'zod';
import { LinearClient } from '../lib/client';
import { spec } from '../spec';

export let deleteIssueTool = SlateTool.create(spec, {
  name: 'Delete Issue',
  key: 'delete_issue',
  description: `Moves an issue and its sub-issues to the trash. Linear deletes trashed issues for good after 30 days; until then "Unarchive Issue" brings them back.`,
  tags: {
    destructive: true,
    readOnly: false
  }
})
  .input(
    z.object({
      issueId: z.string().describe('Issue ID (UUID or identifier like ENG-123)')
    })
  )
  .output(
    z.object({
      success: z.boolean()
    })
  )
  .handleInvocation(async ctx => {
    let client = new LinearClient(ctx.auth.token);
    let result = await client.deleteIssue(ctx.input.issueId);

    return {
      output: { success: result.success },
      message: result.success
        ? `Moved issue **${ctx.input.issueId}** to the trash`
        : `Failed to delete issue ${ctx.input.issueId}`
    };
  })
  .build();
