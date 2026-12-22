import { SlateTool } from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

export let getWorkspace = SlateTool.create(spec, {
  name: 'Get Workspace',
  key: 'get_workspace',
  description: `Retrieve workspace details including branding and the newest published changelog entry. Requires an API key with admin and changelogs:read access.`,
  tags: {
    readOnly: true
  }
})
  .input(
    z.object({
      workspaceId: z
        .string()
        .optional()
        .describe('Optional. Must match the workspace of the API key.')
    })
  )
  .output(
    z.object({
      workspaceId: z.string().describe('Workspace ID'),
      name: z.string().describe('Workspace name'),
      domain: z.string().describe('Workspace domain'),
      logoUrl: z.string().nullable().describe('Workspace logo URL'),
      customDomain: z.string().nullable().describe('Custom domain'),
      changelogPublic: z.boolean().optional().describe('No longer returned by Productlane'),
      latestChangelog: z
        .object({
          changelogId: z.string().describe('Latest changelog ID'),
          title: z.string().describe('Latest changelog title'),
          published: z.boolean().describe('Whether it is published'),
          date: z.string().nullable().describe('Changelog date')
        })
        .nullable()
        .describe('Latest changelog entry')
    })
  )
  .handleInvocation(async ctx => {
    let client = new Client({ token: ctx.auth.token });
    let workspaceId = await client.workspaceId(ctx.input.workspaceId);
    let w = await client.getWorkspaceSettings();
    let latest = (await client.listChangelogs({ published: true, archived: false, limit: 1 }))
      .data[0];

    return {
      output: {
        workspaceId,
        name: w.name,
        domain: w.domain,
        logoUrl: w.logo_url ?? null,
        customDomain: w.custom_domain ?? null,
        latestChangelog: latest
          ? {
              changelogId: latest.id,
              title: latest.title,
              published: latest.published,
              date: latest.date ?? null
            }
          : null
      },
      message: `Retrieved workspace **${w.name}** (${w.domain}).`
    };
  })
  .build();
