import { SlateTool } from 'slates';
import { z } from 'zod';
import { rejectFingertipOperation } from '../lib/retirement';
import { spec } from '../spec';

export let deleteSite = SlateTool.create(spec, {
  name: 'Delete Site',
  key: 'delete_site',
  description:
    'DEPRECATED — Fingertip closed on May 1, 2026. This operation is unavailable; the tool is retained only for compatibility.',
  instructions: ['Fingertip has closed. Do not use this tool for new workflows.'],
  tags: { destructive: true, deprecated: true }
})
  .input(
    z.object({
      siteId: z.string().describe('ID of the site to delete')
    })
  )
  .output(
    z.object({
      success: z.boolean()
    })
  )
  .handleInvocation(async () => rejectFingertipOperation())
  .build();
