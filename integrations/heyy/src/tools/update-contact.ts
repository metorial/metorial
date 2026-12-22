import { createApiServiceError, SlateTool } from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import {
  contactOutput,
  mapContacts,
  resolveAttributes,
  resolveLabelIds
} from '../lib/contacts';
import { runSteps, type Step } from '../lib/steps';
import { spec } from '../spec';

export let updateContactTool = SlateTool.create(spec, {
  name: 'Update Contact',
  key: 'update_contact',
  description: `Update an existing contact's details in your Heyy business account. You can modify names, labels, and custom attributes. Note that email and phone number cannot be changed after creation.`,
  constraints: [
    'Email and phone number cannot be updated after contact creation.',
    'Labels and custom attributes must already exist in Heyy.',
    'Labels are added to the current ones. Set replaceLabels to true to also remove every label that is not listed.',
    'Changes are applied one request at a time, so a failure can leave earlier changes in place.'
  ]
})
  .input(
    z.object({
      contactId: z.string().describe('ID of the contact to update'),
      firstName: z.string().nullable().optional().describe('Updated first name'),
      lastName: z.string().nullable().optional().describe('Updated last name'),
      labels: z
        .array(
          z.object({
            name: z.string().describe('Label name')
          })
        )
        .optional()
        .describe(
          'Labels to add to the contact. Current labels are kept unless replaceLabels is true.'
        ),
      replaceLabels: z
        .boolean()
        .optional()
        .describe(
          'Set to true to make labels the complete list, removing all other labels. With an empty list this removes every label. Default false.'
        ),
      attributes: z
        .array(
          z.object({
            externalId: z.string().describe('Name or ID of an existing custom attribute'),
            value: z.string().describe('Attribute value')
          })
        )
        .optional()
        .describe(
          'Custom attributes to set. Attributes not listed are kept. For a multi-select attribute, the value becomes its only selection.'
        )
    })
  )
  .output(z.object(contactOutput))
  .handleInvocation(async ctx => {
    let client = new Client({ token: ctx.auth.token });
    let { contactId, firstName, lastName, replaceLabels } = ctx.input;
    if (replaceLabels && !ctx.input.labels) {
      throw createApiServiceError('Provide labels when replaceLabels is true.');
    }
    if (ctx.input.labels?.length === 0 && !replaceLabels) {
      throw createApiServiceError(
        'An empty labels list changes nothing. To remove every label, also set replaceLabels to true.'
      );
    }
    let labelIds = ctx.input.labels && (await resolveLabelIds(client, ctx.input.labels));
    let changes = await resolveAttributes(client, ctx.input.attributes);
    let updated = await client.getContact(contactId);
    let steps: Step[] = [];

    if (firstName !== undefined || lastName !== undefined || changes) {
      // Send the existing values too, so attributes that are not listed cannot be dropped.
      let attributes = changes && [
        ...(updated.attributes ?? []).flatMap((entry: any) =>
          entry.attribute &&
          entry.value != null &&
          !changes.some(change => change.id === entry.attribute.id)
            ? [{ id: entry.attribute.id as string, value: entry.value }]
            : []
        ),
        ...changes
      ];
      steps.push({
        label: 'contact details',
        run: async () => {
          updated = await client.updateContact(contactId, {
            firstName,
            lastName,
            attributes
          });
        }
      });
    }

    if (labelIds) {
      let current: string[] = (updated.labels ?? []).map((label: any) => label.id);
      let added = labelIds.filter(id => !current.includes(id));
      let removed = replaceLabels ? current.filter(id => !labelIds.includes(id)) : [];
      if (added.length) {
        steps.push({
          label: 'adding labels',
          run: async () => {
            updated = await client.addContactLabels(contactId, added);
          }
        });
      }
      if (removed.length) {
        steps.push({
          label: 'removing labels',
          run: async () => {
            updated = await client.removeContactLabels(contactId, removed);
          }
        });
      }
    }

    await runSteps(steps);

    let [contact] = await mapContacts(client, [updated]);
    let name = [contact!.firstName, contact!.lastName].filter(Boolean).join(' ') || 'Unnamed';

    return {
      output: contact!,
      message: `Updated contact **${name}** (${contact!.contactId}).`
    };
  })
  .build();
