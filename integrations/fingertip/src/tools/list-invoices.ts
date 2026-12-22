import { SlateTool } from 'slates';
import { z } from 'zod';
import { rejectFingertipOperation } from '../lib/retirement';
import { spec } from '../spec';

export let listInvoices = SlateTool.create(spec, {
  name: 'List Invoices',
  key: 'list_invoices',
  description:
    'DEPRECATED — Fingertip closed on May 1, 2026. This operation is unavailable; the tool is retained only for compatibility.',
  instructions: ['Fingertip has closed. Do not use this tool for new workflows.'],
  tags: { readOnly: true, deprecated: true }
})
  .input(
    z.object({
      siteId: z.string().describe('ID of the site to list invoices for'),
      status: z
        .enum(['DRAFT', 'PENDING', 'VOID', 'PAID', 'UNPAID', 'REFUNDED', 'PROCESSING'])
        .optional()
        .describe('Filter by invoice status'),
      cursor: z.string().optional().describe('Pagination cursor'),
      pageSize: z
        .number()
        .optional()
        .describe('Number of items per page (default: 10, max: 25)'),
      sortBy: z
        .enum(['createdAt', 'updatedAt', 'dueAt', 'invoiceNumber'])
        .optional()
        .describe('Field to sort by'),
      sortDirection: z.enum(['asc', 'desc']).optional().describe('Sort direction')
    })
  )
  .output(
    z.object({
      invoices: z.array(
        z.object({
          invoiceId: z.string(),
          invoiceNumber: z.string(),
          status: z.string(),
          currency: z.string(),
          totalInCents: z.number(),
          amountPaidInCents: z.number(),
          amountRemainingInCents: z.number(),
          dueAt: z.string().nullable(),
          completedAt: z.string().nullable(),
          memo: z.string().nullable(),
          footer: z.string().nullable(),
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
