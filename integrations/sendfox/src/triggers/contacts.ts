import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

let pageSize = 1000;
let windowSeconds = 60 * 60;
let settleSeconds = 2 * 60;
let timestamp = z.iso.datetime({ offset: true });
let accountId = z.number().int().positive();
let contactCount = z.object({ count: z.number().int().nonnegative() });
let contactsPage = z.object({
  current_page: z.literal(1),
  total: z.number().int().nonnegative(),
  data: z
    .array(
      z.object({
        id: z.number().int().positive(),
        email: z.string().min(1),
        created_at: timestamp,
        first_name: z.string().nullish(),
        last_name: z.string().nullish()
      })
    )
    .max(pageSize)
});
let utcSeconds = z.number().int().min(0).max(8_640_000_000_000);
let stateSchema = z.object({ accountId, through: utcSeconds });
let contact = z.object({
  accountId,
  contactId: z.number().int().positive(),
  email: z.string(),
  firstName: z.string().nullable(),
  lastName: z.string().nullable(),
  createdAt: timestamp
});
let created = contact.extend({ kind: z.literal('contact.created') });
let eventId = (row: z.infer<typeof contact>) =>
  `contact.created:${row.accountId}:${row.contactId}`;
let time = (seconds: number) => new Date(seconds * 1000).toISOString();
let readAccount = async (client: Client) =>
  parseWithServiceError(
    accountId,
    (await client.getMe())?.id,
    'SendFox did not return an account ID.'
  );

export let contacts = triggerGroup(spec, {
  key: 'contacts',
  name: 'Contact Creation Events',
  description:
    'Receives SendFox contacts created after activation. Requires a plan with contact listing access.',
  eventSchema: created
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      let client = new Client({ token: ctx.auth.token });
      let id = await readAccount(client);
      let now = Math.floor(Date.now() / 1000);
      if (ctx.input.state == null) {
        parseWithServiceError(
          contactCount,
          await client.countContacts(),
          'SendFox did not return a contact count; contact polling was not activated.'
        );
        return { events: [], updatedState: { accountId: id, through: now } };
      }
      let state = parseWithServiceError(
        stateSchema,
        ctx.input.state,
        'The saved SendFox contact checkpoint is invalid.'
      );
      if (state.accountId !== id)
        throw createApiServiceError(
          'The SendFox contact checkpoint belongs to a different account.'
        );
      let latest = now - settleSeconds;
      if (latest <= state.through) return { events: [] };
      let start = state.through;
      let end = Math.min(latest, start + windowSeconds);

      // The API documents half-open creation filters but no stable sort. Use a
      // complete first page for each immutable time partition, never an offset.
      for (;;) {
        let page = parseWithServiceError(
          contactsPage,
          await client.listContactsCreatedInWindow(time(start), time(end)),
          'SendFox returned an invalid page of contacts.'
        );
        if (page.total > pageSize) {
          if (end - start <= 1)
            throw createApiServiceError(
              `SendFox returned more than 1,000 contacts created at ${time(start)}. The checkpoint was not advanced. Contact SendFox support to reconcile the affected second before resetting the callback.`,
              { reason: 'sendfox_contacts_dense_second' }
            );
          end = start + Math.floor((end - start) / 2);
          continue;
        }
        let ids = new Set<number>();
        if (page.data.length !== page.total)
          throw createApiServiceError(
            'SendFox returned an incomplete contact page; the contact checkpoint was not advanced.'
          );
        let events = page.data.map(row => {
          let createdAt = Date.parse(row.created_at);
          if (createdAt < start * 1000 || createdAt >= end * 1000 || ids.has(row.id))
            throw createApiServiceError(
              'SendFox returned a duplicate contact or one outside the requested window; the contact checkpoint was not advanced.'
            );
          ids.add(row.id);
          let payload = {
            kind: 'contact.created' as const,
            accountId: id,
            contactId: row.id,
            email: row.email,
            firstName: row.first_name ?? null,
            lastName: row.last_name ?? null,
            createdAt: row.created_at
          };
          return { payload, idempotencyKey: eventId(payload) };
        });
        return { events, updatedState: { accountId: id, through: end } };
      }
    }
  })
  .routingMatchers(async ctx => [
    { accountId: await readAccount(new Client({ token: ctx.auth.token })) }
  ])
  .build();

export let contactCreated = SlateTrigger.create(spec, {
  key: 'contact_created',
  name: 'Contact Created'
})
  .triggerGroup(contacts)
  .input(created)
  .output(contact)
  .eventAttributes(['contactId'])
  .matches(payload => created.safeParse(payload).success)
  .map(async ({ input: { kind, ...output } }) => ({ type: kind, id: eventId(output), output }))
  .build();
