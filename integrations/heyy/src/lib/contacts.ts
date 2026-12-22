import { createApiServiceError } from 'slates';
import { z } from 'zod';
import type { Client, ContactWrite } from './client';

export let contactOutput = {
  contactId: z.string().describe('Unique identifier of the contact'),
  firstName: z.string().nullable().optional().describe('First name of the contact'),
  lastName: z.string().nullable().optional().describe('Last name of the contact'),
  phoneNumber: z.string().nullable().optional().describe('Phone number of the contact'),
  email: z.string().nullable().optional().describe('Email address of the contact'),
  labels: z
    .array(z.string())
    .optional()
    .describe('Names of the assigned labels (label IDs if the names cannot be read)'),
  attributes: z
    .array(z.object({ name: z.string(), value: z.string() }))
    .optional()
    .describe('Custom attributes of the contact that have a value'),
  createdAt: z.string().optional().describe('When the contact was created'),
  updatedAt: z.string().optional().describe('When the contact was last updated')
};

export let mapContacts = async (client: Client, contacts: any[]) => {
  let labels = contacts.some(contact => contact.labels?.length)
    ? // A failed name lookup must not make a completed contact write look failed.
      await client.listLabels().catch(() => [])
    : [];
  let names = new Map<string, string>(labels.map(label => [label.id, label.name]));

  return contacts.map(contact => ({
    contactId: contact.id as string,
    firstName: contact.firstName ?? null,
    lastName: contact.lastName ?? null,
    phoneNumber: contact.phoneNumber ?? null,
    email: contact.email ?? null,
    labels: (contact.labels ?? []).map((label: any) => names.get(label.id) ?? label.id),
    attributes: (contact.attributes ?? []).flatMap((entry: any) =>
      entry.attribute && entry.value != null
        ? [
            {
              name: entry.attribute.name as string,
              value: Array.isArray(entry.value) ? entry.value.join(', ') : String(entry.value)
            }
          ]
        : []
    ),
    createdAt: contact.createdAt,
    updatedAt: contact.updatedAt
  }));
};

let findByName = (records: any[], name: string) => {
  let exact = records.filter(record => record.name === name);
  if (exact.length === 1) return exact[0];
  let loose = records.filter(record => record.name?.toLowerCase() === name.toLowerCase());
  return loose.length === 1 ? loose[0] : undefined;
};

export let resolveLabelIds = async (client: Client, wanted: Array<{ name: string }>) => {
  if (!wanted.length) return [];
  let labels = await client.listLabels();
  let missing: string[] = [];
  let ids = wanted.flatMap(({ name }) => {
    let label = findByName(labels, name);
    if (!label) missing.push(name);
    return label ? [label.id as string] : [];
  });
  if (missing.length) {
    throw createApiServiceError(
      `No single Heyy label matches: ${missing.join(', ')}. Create the label in Heyy first and use its exact name.`
    );
  }
  return [...new Set(ids)];
};

export let resolveAttributes = async (
  client: Client,
  wanted: Array<{ externalId: string; value: string }> | undefined
): Promise<ContactWrite['attributes']> => {
  if (!wanted?.length) return undefined;
  let attributes = await client.listAttributes();

  return wanted.map(({ externalId, value }) => {
    let attribute =
      attributes.find(record => record.id === externalId) ??
      findByName(attributes, externalId);
    if (!attribute) {
      throw createApiServiceError(
        `No Heyy attribute matches "${externalId}". Use the name or ID of an existing attribute.`
      );
    }
    if (attribute.type === 'number') {
      if (value.trim() === '' || !Number.isFinite(Number(value))) {
        throw createApiServiceError(`Attribute "${externalId}" requires a number.`);
      }
      return { id: attribute.id, value: Number(value) };
    }
    return {
      id: attribute.id,
      value: attribute.type === 'multi_select' ? [value] : value
    };
  });
};
