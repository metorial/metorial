import { SlateTool } from 'slates';
import { z } from 'zod';
import { rejectFingertipOperation } from '../lib/retirement';
import { spec } from '../spec';

export let createSite = SlateTool.create(spec, {
  name: 'Create Site',
  key: 'create_site',
  description:
    'DEPRECATED — Fingertip closed on May 1, 2026. This operation is unavailable; the tool is retained only for compatibility.',
  instructions: ['Fingertip has closed. Do not use this tool for new workflows.'],
  tags: { deprecated: true }
})
  .input(
    z.object({
      name: z.string().describe('Name of the site'),
      slug: z.string().describe('URL-friendly identifier for the site'),
      businessType: z.string().describe('Type of business the site represents'),
      description: z.string().optional().describe('Description of the site'),
      status: z
        .enum(['EMPTY', 'UNPUBLISHED', 'PREVIEW', 'SOFT_CLAIM', 'ENABLED', 'DEMO', 'ARCHIVED'])
        .optional()
        .describe('Initial status of the site'),
      timeZone: z
        .string()
        .optional()
        .describe('Time zone for the site (e.g., America/New_York)'),
      workspaceId: z.string().optional().describe('ID of the workspace this site belongs to')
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
