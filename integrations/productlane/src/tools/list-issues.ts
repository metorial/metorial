import { createApiServiceError, SlateTool } from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

let issueSchema = z.object({
  issueId: z.string().describe('Unique ID of the issue'),
  identifier: z.string().describe('Issue identifier (e.g. TEAM-123)'),
  title: z.string().describe('Issue title'),
  description: z.string().nullable().describe('Issue description'),
  status: z.string().describe('Issue status'),
  priority: z.number().nullable().describe('Issue priority, when numeric'),
  priorityLabel: z.string().describe('Issue priority as returned by Productlane'),
  team: z.string().describe('Linear team ID'),
  projectId: z.string().nullable().describe('Parent project ID'),
  upvotes: z.number().optional().describe('No longer returned. Use list_upvotes.'),
  importanceScore: z.number().describe('Importance score'),
  url: z.string().describe('Issue URL'),
  createdAt: z.string().describe('Creation timestamp'),
  updatedAt: z.string().describe('Last updated timestamp')
});

export let listIssues = SlateTool.create(spec, {
  name: 'List Portal Issues',
  key: 'list_issues',
  description: `List all issues visible on the public portal. Issues represent individual work items within projects that customers can view and upvote.`,
  tags: {
    readOnly: true
  }
})
  .input(
    z.object({
      workspaceId: z
        .string()
        .optional()
        .describe('Optional. Must match the workspace of the API key.'),
      language: z
        .string()
        .optional()
        .describe('No longer supported by Productlane; the request fails if set.')
    })
  )
  .output(
    z.object({
      issues: z.array(issueSchema).describe('List of portal issues')
    })
  )
  .handleInvocation(async ctx => {
    if (ctx.input.language) {
      throw createApiServiceError(
        'Productlane no longer offers translated roadmap issues here. Omit language.'
      );
    }

    let client = new Client({ token: ctx.auth.token });
    await client.workspaceId(ctx.input.workspaceId);
    let issues = (await client.listIssues()).map((i: any) => {
      let priority = i.priority?.trim() ? Number(i.priority) : Number.NaN;
      return {
        issueId: i.id,
        identifier: i.identifier,
        title: i.title,
        description: i.description ?? null,
        status: i.status,
        priority: Number.isFinite(priority) ? priority : null,
        priorityLabel: i.priority,
        team: i.linear_team_id,
        projectId: i.project_id ?? null,
        importanceScore: i.total_score ?? 0,
        url: i.url,
        createdAt: i.created_at,
        updatedAt: i.updated_at
      };
    });

    return {
      output: { issues },
      message: `Found **${issues.length}** portal issues.`
    };
  })
  .build();
