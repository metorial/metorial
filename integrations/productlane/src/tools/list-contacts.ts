import { SlateTool } from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { contactFields } from '../lib/contacts';
import { nextCursorOutput, pageInput, pageParams, pageResult } from '../lib/pagination';
import { spec } from '../spec';

let contactSchema = z.object({
  contactId: z.string().describe('Unique ID of the contact'),
  email: z.string().nullable().describe('Contact email address'),
  name: z.string().nullable().describe('Contact name'),
  imageUrl: z.string().nullable().describe('Contact profile image URL'),
  companyId: z.string().nullable().describe('Associated company ID'),
  workspaceId: z.string().describe('Workspace ID'),
  createdAt: z.string().describe('Creation timestamp'),
  updatedAt: z.string().describe('Last updated timestamp')
});

export let listContacts = SlateTool.create(spec, {
  name: 'List Contacts',
  key: 'list_contacts',
  description: `List contacts in your Productlane workspace. Supports filtering by email or company, and cursor pagination.`,
  tags: {
    readOnly: true
  }
})
  .input(
    z.object({
      email: z
        .string()
        .optional()
        .describe('Filter by email address (case-insensitive partial match)'),
      companyId: z.string().optional().describe('Filter contacts by company ID'),
      ...pageInput
    })
  )
  .output(
    z.object({
      contacts: z.array(contactSchema).describe('List of contacts'),
      hasMore: z.boolean().describe('Whether more results are available'),
      count: z.number().describe('Number of contacts on this page'),
      nextCursor: nextCursorOutput
    })
  )
  .handleInvocation(async ctx => {
    let client = new Client({ token: ctx.auth.token });
    let params = {
      ...pageParams(ctx.input),
      email: ctx.input.email,
      company_id: ctx.input.companyId
    };
    let workspaceId = await client.workspaceId();
    let result = await client.listContacts(params);
    let contacts = result.data.map((c: any) => contactFields(c, workspaceId));

    return {
      output: { contacts, count: contacts.length, ...pageResult(result) },
      message: `Found **${contacts.length}** contacts.${result.page.has_more ? ' More results are available.' : ''}`
    };
  })
  .build();
