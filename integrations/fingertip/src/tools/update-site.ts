import { SlateTool } from 'slates';
import { z } from 'zod';
import { rejectFingertipOperation } from '../lib/retirement';
import { spec } from '../spec';

export let updateSite = SlateTool.create(spec, {
  name: 'Update Site',
  key: 'update_site',
  description:
    'DEPRECATED — Fingertip closed on May 1, 2026. This operation is unavailable; the tool is retained only for compatibility.',
  instructions: ['Fingertip has closed. Do not use this tool for new workflows.'],
  tags: { deprecated: true }
})
  .input(
    z.object({
      siteId: z.string().describe('ID of the site to update'),
      name: z.string().optional().describe('New name for the site'),
      slug: z.string().optional().describe('New URL-friendly slug'),
      description: z.string().nullable().optional().describe('New description'),
      status: z
        .enum(['EMPTY', 'UNPUBLISHED', 'PREVIEW', 'SOFT_CLAIM', 'ENABLED', 'DEMO', 'ARCHIVED'])
        .optional()
        .describe('New status'),
      businessType: z.string().nullable().optional().describe('New business type'),
      timeZone: z.string().nullable().optional().describe('New time zone'),
      workspaceId: z.string().nullable().optional().describe('New workspace ID'),
      homePageId: z.string().nullable().optional().describe('New home page ID')
    })
  )
  .output(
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
  )
  .handleInvocation(async () => rejectFingertipOperation())
  .build();
