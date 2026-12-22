import { SlateTool } from 'slates';
import { z } from 'zod';
import { rejectFingertipOperation } from '../lib/retirement';
import { spec } from '../spec';

export let listOrders = SlateTool.create(spec, {
  name: 'List Orders',
  key: 'list_orders',
  description:
    'DEPRECATED — Fingertip closed on May 1, 2026. This operation is unavailable; the tool is retained only for compatibility.',
  instructions: ['Fingertip has closed. Do not use this tool for new workflows.'],
  tags: { readOnly: true, deprecated: true }
})
  .input(
    z.object({
      siteSlug: z.string().describe('Site slug to retrieve orders for'),
      cursor: z.string().optional().describe('Pagination cursor'),
      pageSize: z
        .number()
        .optional()
        .describe('Number of items per page (default: 10, max: 25)')
    })
  )
  .output(
    z.object({
      orders: z.array(
        z.object({
          orderId: z.string(),
          orderNumber: z.number(),
          status: z.string(),
          totalInCents: z.number(),
          currency: z.string(),
          customerName: z.string(),
          customerEmail: z.string(),
          siteId: z.string(),
          orderItems: z.array(
            z.object({
              orderItemId: z.string(),
              name: z.string(),
              quantity: z.number(),
              priceInCents: z.number(),
              originalPriceInCents: z.number(),
              taxInCents: z.number()
            })
          ),
          createdAt: z.string()
        })
      ),
      total: z.number(),
      hasNextPage: z.boolean(),
      endCursor: z.string().optional()
    })
  )
  .handleInvocation(async () => rejectFingertipOperation())
  .build();
