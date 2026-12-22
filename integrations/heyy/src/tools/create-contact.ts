import { SlateTool } from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import {
  contactOutput,
  mapContacts,
  resolveAttributes,
  resolveLabelIds
} from '../lib/contacts';
import { spec } from '../spec';

export let createContactTool = SlateTool.create(spec, {
  name: 'Create Contact',
  key: 'create_contact',
  description: `Create a new contact in your Heyy business account. Contacts represent customers or leads that you communicate with across channels. You can set names, email, phone number, labels, and custom attributes.`,
  constraints: ['Labels and custom attributes must already exist in Heyy.']
})
  .input(
    z.object({
      firstName: z.string().nullable().optional().describe('First name of the contact'),
      lastName: z.string().nullable().optional().describe('Last name of the contact'),
      email: z
        .string()
        .nullable()
        .optional()
        .describe('Email address (must be valid email format)'),
      phoneNumber: z.string().nullable().optional().describe('Phone number of the contact'),
      labels: z
        .array(
          z.object({
            name: z.string().describe('Label name')
          })
        )
        .optional()
        .describe('Labels to assign to the contact'),
      attributes: z
        .array(
          z.object({
            externalId: z.string().describe('Name or ID of an existing custom attribute'),
            value: z.string().describe('Attribute value')
          })
        )
        .optional()
        .describe('Custom attributes for the contact')
    })
  )
  .output(z.object(contactOutput))
  .handleInvocation(async ctx => {
    let client = new Client({ token: ctx.auth.token });
    let labelIds = await resolveLabelIds(client, ctx.input.labels ?? []);
    let created = await client.createContact({
      firstName: ctx.input.firstName,
      lastName: ctx.input.lastName,
      email: ctx.input.email,
      phoneNumber: ctx.input.phoneNumber,
      labels: labelIds.length ? labelIds.map(id => ({ id })) : undefined,
      attributes: await resolveAttributes(client, ctx.input.attributes)
    });

    let [contact] = await mapContacts(client, [created]);
    let name = [contact!.firstName, contact!.lastName].filter(Boolean).join(' ') || 'Unnamed';

    return {
      output: contact!,
      message: `Created contact **${name}** (${contact!.contactId}).`
    };
  })
  .build();
