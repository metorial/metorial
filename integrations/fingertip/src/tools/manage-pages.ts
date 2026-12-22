import { SlateTool } from 'slates';
import { z } from 'zod';
import { rejectFingertipOperation } from '../lib/retirement';
import { spec } from '../spec';

let pageOutputSchema = z.object({
  pageId: z.string(),
  slug: z.string(),
  name: z.string().nullable(),
  siteId: z.string(),
  description: z.string().nullable(),
  pageThemeId: z.string().nullable(),
  position: z.number(),
  createdAt: z.string(),
  updatedAt: z.string()
});

export let listPages = SlateTool.create(spec, {
  name: 'List Pages',
  key: 'list_pages',
  description:
    'DEPRECATED — Fingertip closed on May 1, 2026. This operation is unavailable; the tool is retained only for compatibility.',
  instructions: ['Fingertip has closed. Do not use this tool for new workflows.'],
  tags: { readOnly: true, deprecated: true }
})
  .input(
    z.object({
      siteId: z.string().describe('ID of the site to list pages for'),
      cursor: z.string().optional().describe('Pagination cursor'),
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
      pages: z.array(pageOutputSchema),
      total: z.number(),
      hasNextPage: z.boolean(),
      endCursor: z.string().optional()
    })
  )
  .handleInvocation(async () => rejectFingertipOperation())
  .build();

export let getPage = SlateTool.create(spec, {
  name: 'Get Page',
  key: 'get_page',
  description:
    'DEPRECATED — Fingertip closed on May 1, 2026. This operation is unavailable; the tool is retained only for compatibility.',
  instructions: ['Fingertip has closed. Do not use this tool for new workflows.'],
  tags: { readOnly: true, deprecated: true }
})
  .input(
    z.object({
      pageId: z.string().describe('ID of the page to retrieve')
    })
  )
  .output(pageOutputSchema)
  .handleInvocation(async () => rejectFingertipOperation())
  .build();

export let createPage = SlateTool.create(spec, {
  name: 'Create Page',
  key: 'create_page',
  description:
    'DEPRECATED — Fingertip closed on May 1, 2026. This operation is unavailable; the tool is retained only for compatibility.',
  instructions: ['Fingertip has closed. Do not use this tool for new workflows.'],
  tags: { deprecated: true }
})
  .input(
    z.object({
      siteId: z.string().describe('ID of the site to create the page in'),
      slug: z.string().describe('URL-friendly path segment for the page'),
      name: z.string().describe('Name of the page'),
      description: z.string().optional().describe('Description of the page content'),
      position: z.number().optional().describe('Display position order (default: 1)')
    })
  )
  .output(pageOutputSchema)
  .handleInvocation(async () => rejectFingertipOperation())
  .build();

export let updatePage = SlateTool.create(spec, {
  name: 'Update Page',
  key: 'update_page',
  description:
    'DEPRECATED — Fingertip closed on May 1, 2026. This operation is unavailable; the tool is retained only for compatibility.',
  instructions: ['Fingertip has closed. Do not use this tool for new workflows.'],
  tags: { deprecated: true }
})
  .input(
    z.object({
      pageId: z.string().describe('ID of the page to update'),
      slug: z.string().optional().describe('New URL-friendly slug'),
      name: z.string().nullable().optional().describe('New name'),
      description: z.string().nullable().optional().describe('New description'),
      position: z.number().optional().describe('New display position')
    })
  )
  .output(pageOutputSchema)
  .handleInvocation(async () => rejectFingertipOperation())
  .build();

export let deletePage = SlateTool.create(spec, {
  name: 'Delete Page',
  key: 'delete_page',
  description:
    'DEPRECATED — Fingertip closed on May 1, 2026. This operation is unavailable; the tool is retained only for compatibility.',
  instructions: ['Fingertip has closed. Do not use this tool for new workflows.'],
  tags: { destructive: true, deprecated: true }
})
  .input(
    z.object({
      pageId: z.string().describe('ID of the page to delete')
    })
  )
  .output(
    z.object({
      success: z.boolean()
    })
  )
  .handleInvocation(async () => rejectFingertipOperation())
  .build();
