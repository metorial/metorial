import { createApiServiceError, SlateTool } from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { contactOutput, mapContacts } from '../lib/contacts';
import { spec } from '../spec';

let contactSchema = z.object(contactOutput);

export let listContactsTool = SlateTool.create(spec, {
  name: 'List Contacts',
  key: 'list_contacts',
  description: `List and search contacts in your Heyy business account. Supports pagination, sorting, and search filtering. Returns contact details including names, phone numbers, emails, labels, and custom attributes.`,
  tags: {
    readOnly: true
  }
})
  .input(
    z.object({
      page: z.string().optional().describe('Page number, starting at 0'),
      pageSize: z
        .string()
        .optional()
        .describe('Number of contacts per page, 1 to 100 (default 10)'),
      sortBy: z
        .enum(['firstName', 'lastName', 'phoneNumber', 'createdAt', 'updatedAt'])
        .optional()
        .describe('Field to sort by'),
      order: z.enum(['ASC', 'DESC']).optional().describe('Sort order'),
      search: z.string().optional().describe('Search by full name, phone number, or email')
    })
  )
  .output(
    z.object({
      contacts: z.array(contactSchema).describe('List of contacts'),
      total: z.number().optional().describe('Total number of matching contacts')
    })
  )
  .handleInvocation(async ctx => {
    let page = Number(ctx.input.page ?? '0');
    let limit = Number(ctx.input.pageSize ?? '10');
    if (!Number.isInteger(page) || page < 0) {
      throw createApiServiceError('page must be a whole number, starting at 0.');
    }
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
      throw createApiServiceError('pageSize must be a whole number from 1 to 100.');
    }

    let client = new Client({ token: ctx.auth.token });
    let { sortBy, order, search } = ctx.input;
    let result = await client.searchContacts({
      search,
      sortBy:
        sortBy || order
          ? `${order === 'DESC' ? 'desc' : 'asc'}(${sortBy ?? 'createdAt'})`
          : undefined,
      pagination: { page, limit }
    });

    let contacts = await mapContacts(client, result.data);

    return {
      output: { contacts, total: result.pagination?.total },
      message: `Found **${contacts.length}** contact(s).`
    };
  })
  .build();
