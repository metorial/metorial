import { SlateTool } from 'slates';
import { z } from 'zod';
import { rejectFingertipOperation } from '../lib/retirement';
import { spec } from '../spec';

let contactOutputSchema = z.object({
  contactId: z.string(),
  siteId: z.string(),
  email: z.string(),
  name: z.string().nullable(),
  firstName: z.string().nullable(),
  lastName: z.string().nullable(),
  phone: z.string().nullable(),
  businessName: z.string().nullable(),
  jobTitle: z.string().nullable(),
  marketingStatus: z.string(),
  source: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string()
});

export let listContacts = SlateTool.create(spec, {
  name: 'List Contacts',
  key: 'list_contacts',
  description:
    'DEPRECATED — Fingertip closed on May 1, 2026. This operation is unavailable; the tool is retained only for compatibility.',
  instructions: ['Fingertip has closed. Do not use this tool for new workflows.'],
  tags: { readOnly: true, deprecated: true }
})
  .input(
    z.object({
      siteId: z.string().describe('ID of the site to list contacts for'),
      search: z.string().optional().describe('Search term to filter contacts'),
      marketingStatuses: z
        .array(
          z.enum([
            'SUBSCRIBED',
            'UNSUBSCRIBED',
            'CLEANED',
            'PENDING',
            'TRANSACTIONAL',
            'ARCHIVED'
          ])
        )
        .optional()
        .describe('Filter by marketing statuses'),
      createdAfter: z
        .string()
        .optional()
        .describe('Filter contacts created after this date (ISO 8601)'),
      cursor: z.string().optional().describe('Pagination cursor'),
      pageSize: z
        .number()
        .optional()
        .describe('Number of items per page (default: 10, max: 25)')
    })
  )
  .output(
    z.object({
      contacts: z.array(
        contactOutputSchema.extend({
          rating: z.number().nullable(),
          formResponsesCount: z.number(),
          appointmentsCount: z.number(),
          ordersCount: z.number(),
          invoicesCount: z.number()
        })
      ),
      total: z.number(),
      hasNextPage: z.boolean(),
      endCursor: z.string().optional()
    })
  )
  .handleInvocation(async () => rejectFingertipOperation())
  .build();

export let createContact = SlateTool.create(spec, {
  name: 'Create Contact',
  key: 'create_contact',
  description:
    'DEPRECATED — Fingertip closed on May 1, 2026. This operation is unavailable; the tool is retained only for compatibility.',
  instructions: ['Fingertip has closed. Do not use this tool for new workflows.'],
  tags: { deprecated: true }
})
  .input(
    z.object({
      siteId: z.string().describe('ID of the site to add the contact to'),
      email: z.string().describe('Email address of the contact'),
      firstName: z.string().optional().describe('First name'),
      lastName: z.string().optional().describe('Last name'),
      phone: z.string().optional().describe('Phone number'),
      notes: z.string().optional().describe('Additional notes about the contact'),
      marketingStatus: z
        .enum([
          'SUBSCRIBED',
          'UNSUBSCRIBED',
          'CLEANED',
          'PENDING',
          'TRANSACTIONAL',
          'ARCHIVED'
        ])
        .optional()
        .describe('Marketing communication status')
    })
  )
  .output(contactOutputSchema)
  .handleInvocation(async () => rejectFingertipOperation())
  .build();
