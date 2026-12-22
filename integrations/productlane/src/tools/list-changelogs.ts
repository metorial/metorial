import { SlateTool } from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { nextCursorOutput, pageInput, pageParams, pageResult } from '../lib/pagination';
import { spec } from '../spec';

let changelogSchema = z.object({
  changelogId: z.string().describe('Unique ID of the changelog entry'),
  title: z.string().describe('Changelog title'),
  published: z.boolean().describe('Whether the changelog is published'),
  archived: z.boolean().describe('Whether the changelog is archived'),
  date: z.string().nullable().describe('Changelog date'),
  imageUrl: z.string().nullable().describe('Cover image URL'),
  workspaceId: z.string().describe('Workspace ID'),
  createdAt: z.string().describe('Creation timestamp'),
  updatedAt: z.string().describe('Last updated timestamp')
});

export let listChangelogs = SlateTool.create(spec, {
  name: 'List Changelogs',
  key: 'list_changelogs',
  description: `List changelog entries, newest first, including drafts and archived entries. Supports cursor pagination.`,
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
      language: z.string().optional().describe('Language code for localized content'),
      published: z.boolean().optional().describe('Filter by published status'),
      ...pageInput
    })
  )
  .output(
    z.object({
      changelogs: z.array(changelogSchema).describe('List of changelog entries'),
      hasMore: z.boolean().describe('Whether more results are available'),
      nextCursor: nextCursorOutput
    })
  )
  .handleInvocation(async ctx => {
    let client = new Client({ token: ctx.auth.token });
    let params = {
      ...pageParams(ctx.input),
      language: ctx.input.language,
      published: ctx.input.published
    };
    let workspaceId = await client.workspaceId(ctx.input.workspaceId);
    let result = await client.listChangelogs(params);

    let changelogs = result.data.map((c: any) => ({
      changelogId: c.id,
      title: c.title,
      published: c.published,
      archived: c.archived,
      date: c.date ?? null,
      imageUrl: c.image_url ?? null,
      workspaceId,
      createdAt: c.created_at,
      updatedAt: c.updated_at
    }));

    return {
      output: { changelogs, ...pageResult(result) },
      message: `Found **${changelogs.length}** changelog entries.`
    };
  })
  .build();
