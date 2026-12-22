import { SlateTool } from 'slates';
import { z } from 'zod';
import { rejectFingertipOperation } from '../lib/retirement';
import { spec } from '../spec';

export let listSites = SlateTool.create(spec, {
  name: 'List Sites',
  key: 'list_sites',
  description:
    'DEPRECATED — Fingertip closed on May 1, 2026. This operation is unavailable; the tool is retained only for compatibility.',
  instructions: ['Fingertip has closed. Do not use this tool for new workflows.'],
  tags: { readOnly: true, deprecated: true }
})
  .input(
    z.object({
      search: z.string().optional().describe('Search query to filter sites by name'),
      workspaceId: z.string().optional().describe('Filter sites by workspace ID'),
      statuses: z
        .array(
          z.enum([
            'EMPTY',
            'UNPUBLISHED',
            'PREVIEW',
            'SOFT_CLAIM',
            'ENABLED',
            'DEMO',
            'ARCHIVED'
          ])
        )
        .optional()
        .describe('Filter by site statuses'),
      cursor: z.string().optional().describe('Pagination cursor for next page'),
      pageSize: z
        .number()
        .optional()
        .describe('Number of items per page (default: 10, max: 25)'),
      sortBy: z.enum(['createdAt', 'updatedAt']).optional().describe('Field to sort by'),
      sortDirection: z.enum(['asc', 'desc']).optional().describe('Sort direction')
    })
  )
  .output(
    z.object({
      sites: z.array(
        z.object({
          siteId: z.string(),
          name: z.string(),
          slug: z.string(),
          description: z.string().nullable(),
          businessType: z.string().nullable(),
          status: z.string(),
          timeZone: z.string().nullable(),
          workspaceId: z.string().nullable(),
          createdAt: z.string(),
          updatedAt: z.string()
        })
      ),
      total: z.number(),
      hasNextPage: z.boolean(),
      endCursor: z.string().optional()
    })
  )
  .handleInvocation(async () => rejectFingertipOperation())
  .build();
