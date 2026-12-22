import { SlateTool } from 'slates';
import { z } from 'zod';
import { rejectFingertipOperation } from '../lib/retirement';
import { spec } from '../spec';

export let listEventTypes = SlateTool.create(spec, {
  name: 'List Event Types',
  key: 'list_event_types',
  description:
    'DEPRECATED — Fingertip closed on May 1, 2026. This operation is unavailable; the tool is retained only for compatibility.',
  instructions: ['Fingertip has closed. Do not use this tool for new workflows.'],
  tags: { readOnly: true, deprecated: true }
})
  .input(
    z.object({
      siteId: z.string().describe('ID of the site to list event types for'),
      cursor: z.string().optional().describe('Pagination cursor'),
      pageSize: z
        .number()
        .optional()
        .describe('Number of items per page (default: 10, max: 25)'),
      sortBy: z
        .enum(['createdAt', 'updatedAt', 'position'])
        .optional()
        .describe('Field to sort by'),
      sortDirection: z.enum(['asc', 'desc']).optional().describe('Sort direction')
    })
  )
  .output(
    z.object({
      eventTypes: z.array(
        z.object({
          eventTypeId: z.string(),
          name: z.string(),
          slug: z.string(),
          description: z.string().nullable(),
          length: z.number().describe('Duration in minutes'),
          priceInCents: z.number(),
          currency: z.string(),
          attendanceType: z.string(),
          maxAttendees: z.number().nullable(),
          requiresConfirmation: z.boolean(),
          hidden: z.boolean(),
          color: z.string().nullable(),
          siteId: z.string(),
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
