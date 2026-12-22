import { createApiServiceError, SlateTool } from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { nextCursorOutput, pageInput, pageParams, pageResult } from '../lib/pagination';
import { spec } from '../spec';

export let createUpvote = SlateTool.create(spec, {
  name: 'Create Upvote',
  key: 'create_upvote',
  description: `Unavailable: Productlane no longer offers a way to add upvotes through its API. Customers can upvote on the portal.`,
  tags: {
    deprecated: true
  }
})
  .input(
    z.object({
      email: z.string().describe('Email address of the voter'),
      projectId: z.string().optional().describe('Project ID to upvote'),
      issueId: z.string().optional().describe('Issue ID to upvote')
    })
  )
  .output(
    z.object({
      upvoteId: z.string().describe('ID of the created upvote'),
      contactId: z.string().describe('ID of the contact who upvoted'),
      projectId: z.string().nullable().describe('Upvoted project ID'),
      issueId: z.string().nullable().describe('Upvoted issue ID'),
      createdAt: z.string().describe('Creation timestamp')
    })
  )
  .handleInvocation(async () => {
    throw createApiServiceError(
      'Productlane removed adding upvotes from its API. Upvote on the portal instead.'
    );
  })
  .build();

export let listUpvotes = SlateTool.create(spec, {
  name: 'List Upvotes',
  key: 'list_upvotes',
  description: `List portal and roadmap upvotes, optionally for one project or issue. Each upvote is a thread of upvote origin.`,
  tags: {
    readOnly: true
  }
})
  .input(
    z.object({
      projectId: z.string().optional().describe('Filter by project ID'),
      issueId: z.string().optional().describe('Filter by issue ID'),
      ...pageInput
    })
  )
  .output(
    z.object({
      upvotes: z
        .array(
          z.object({
            upvoteId: z.string().describe('ID of the upvote thread'),
            contactId: z.string().nullable().describe('Contact ID'),
            projectId: z.string().nullable().describe('Upvoted project ID'),
            issueId: z.string().nullable().describe('Upvoted issue ID'),
            createdAt: z.string().describe('Creation timestamp')
          })
        )
        .describe('List of upvotes'),
      hasMore: z.boolean().describe('Whether more results are available'),
      nextCursor: nextCursorOutput
    })
  )
  .handleInvocation(async ctx => {
    let client = new Client({ token: ctx.auth.token });
    let result = await client.listThreads({
      ...pageParams(ctx.input),
      origin: 'upvote',
      project_id: ctx.input.projectId,
      issue_id: ctx.input.issueId
    });

    let upvotes = result.data.map((t: any) => {
      let needs: any[] = t.customer_needs ?? [];
      return {
        upvoteId: t.id,
        contactId: t.contact?.id ?? null,
        projectId: ctx.input.projectId ?? needs.find(n => n.project_id)?.project_id ?? null,
        issueId: ctx.input.issueId ?? needs.find(n => n.issue_id)?.issue_id ?? null,
        createdAt: t.created_at
      };
    });

    return {
      output: { upvotes, ...pageResult(result) },
      message: `Found **${upvotes.length}** upvotes.`
    };
  })
  .build();

export let deleteUpvote = SlateTool.create(spec, {
  name: 'Delete Upvote',
  key: 'delete_upvote',
  description: `Unavailable: Productlane no longer offers a way to remove upvotes through its API.`,
  tags: {
    destructive: true,
    deprecated: true
  }
})
  .input(
    z.object({
      upvoteId: z.string().describe('ID of the upvote to delete')
    })
  )
  .output(
    z.object({
      success: z.boolean().describe('Whether the deletion was successful')
    })
  )
  .handleInvocation(async () => {
    throw createApiServiceError(
      'Productlane removed deleting upvotes from its API. Manage upvotes in Productlane.'
    );
  })
  .build();
