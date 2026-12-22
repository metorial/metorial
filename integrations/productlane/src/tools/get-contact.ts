import { SlateTool } from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { contactFields } from '../lib/contacts';
import { spec } from '../spec';

export let getContact = SlateTool.create(spec, {
  name: 'Get Contact',
  key: 'get_contact',
  description: `Retrieve detailed information about a specific contact by ID.`,
  tags: {
    readOnly: true
  }
})
  .input(
    z.object({
      contactId: z.string().describe('ID of the contact to retrieve')
    })
  )
  .output(
    z.object({
      contactId: z.string().describe('Unique ID of the contact'),
      email: z.string().nullable().describe('Contact email address'),
      name: z.string().nullable().describe('Contact name'),
      imageUrl: z.string().nullable().describe('Contact profile image URL'),
      companyId: z.string().nullable().describe('Associated company ID'),
      workspaceId: z.string().describe('Workspace ID'),
      createdAt: z.string().describe('Creation timestamp'),
      updatedAt: z.string().describe('Last updated timestamp')
    })
  )
  .handleInvocation(async ctx => {
    let client = new Client({ token: ctx.auth.token });
    let workspaceId = await client.workspaceId();
    let c = await client.getContact(ctx.input.contactId);

    return {
      output: contactFields(c, workspaceId),
      message: `Retrieved contact **${c.name || c.email}** (${c.id}).`
    };
  })
  .build();
