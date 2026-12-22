import { createApiServiceError, SlateTool } from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

let projectSchema = z.object({
  projectId: z.string().describe('Unique ID of the project'),
  name: z.string().describe('Project name'),
  description: z.string().nullable().describe('Project description'),
  color: z.string().nullable().describe('Project color'),
  icon: z.string().nullable().describe('Project icon'),
  state: z.string().nullable().describe('Project state'),
  progress: z.number().nullable().describe('Project progress'),
  upvotes: z.number().optional().describe('No longer returned. Use list_upvotes.'),
  importanceScore: z.number().describe('Importance score'),
  createdAt: z.string().describe('Creation timestamp')
});

export let listProjects = SlateTool.create(spec, {
  name: 'List Portal Projects',
  key: 'list_projects',
  description: `List all projects visible on the public portal/roadmap. Projects represent roadmap items that customers can view and upvote.`,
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
      projects: z.array(projectSchema).describe('List of portal projects')
    })
  )
  .handleInvocation(async ctx => {
    if (ctx.input.language) {
      throw createApiServiceError(
        'Productlane no longer offers translated roadmap projects here. Omit language.'
      );
    }

    let client = new Client({ token: ctx.auth.token });
    await client.workspaceId(ctx.input.workspaceId);
    let projects = (await client.listProjects()).map((p: any) => ({
      projectId: p.id,
      name: p.name,
      description: p.description ?? null,
      color: p.color ?? null,
      icon: p.icon ?? null,
      state: p.state ?? null,
      progress: p.progress ?? null,
      importanceScore: p.total_score ?? 0,
      createdAt: p.created_at
    }));

    return {
      output: { projects },
      message: `Found **${projects.length}** portal projects.`
    };
  })
  .build();
