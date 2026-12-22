import { SlateTool } from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

export let getProject = SlateTool.create(spec, {
  name: 'Get Portal Project',
  key: 'get_project',
  description: `Retrieve detailed information about a specific portal project.`,
  tags: {
    readOnly: true
  }
})
  .input(
    z.object({
      projectId: z.string().describe('ID of the project to retrieve'),
      workspaceId: z
        .string()
        .optional()
        .describe('Optional. Must match the workspace of the API key.')
    })
  )
  .output(
    z.object({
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
    })
  )
  .handleInvocation(async ctx => {
    let client = new Client({ token: ctx.auth.token });
    await client.workspaceId(ctx.input.workspaceId);
    let p = await client.getProject(ctx.input.projectId);

    return {
      output: {
        projectId: p.id,
        name: p.name,
        description: p.description ?? null,
        color: p.color ?? null,
        icon: p.icon ?? null,
        state: p.state ?? null,
        progress: p.progress ?? null,
        importanceScore: p.total_score ?? 0,
        createdAt: p.created_at
      },
      message: `Retrieved project **${p.name}** (${p.id}).`
    };
  })
  .build();
