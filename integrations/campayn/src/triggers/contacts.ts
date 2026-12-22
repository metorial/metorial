import { parseWithServiceError, SlateTrigger, seenEntryKey, triggerGroup } from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const maxLists = 200;

const eventSchema = z.object({
  contactId: z.string(),
  email: z.string().nullable(),
  firstName: z.string().nullable(),
  lastName: z.string().nullable(),
  listId: z.string(),
  listName: z.string().nullable()
});
const stateSchema = z.object({ lastId: z.number() });
const listsSchema = z.array(
  z.looseObject({
    id: z.union([z.string(), z.number()]),
    list_name: z.string().nullish()
  })
);
const contactsSchema = z.array(
  z.looseObject({
    id: z.union([z.string(), z.number()]),
    email: z.string().nullish(),
    first_name: z.string().nullish(),
    last_name: z.string().nullish()
  })
);

export let contactEvents = triggerGroup(spec, {
  key: 'contact_events',
  name: 'Contact Events',
  eventSchema
})
  .routingMatchers(async ctx => [{ connection: seenEntryKey(ctx.auth.token) }])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      let state =
        ctx.input.state == null
          ? undefined
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'The saved Campayn contact checkpoint is invalid.'
            );
      let client = new Client({ token: ctx.auth.token });
      let lists = parseWithServiceError(
        listsSchema,
        await client.getLists(),
        'Campayn returned invalid lists.'
      );
      if (lists.length > maxLists) {
        ctx.warn(`Watching only the first ${maxLists} of ${lists.length} Campayn lists.`);
      }
      let lastId = state?.lastId ?? 0;
      let found: z.infer<typeof eventSchema>[] = [];
      for (let list of lists.slice(0, maxLists)) {
        let contacts = parseWithServiceError(
          contactsSchema,
          await client.getListContacts(String(list.id)),
          'Campayn returned invalid contacts.'
        );
        for (let contact of contacts) {
          let id = Number(contact.id);
          if (!Number.isSafeInteger(id)) continue;
          lastId = Math.max(lastId, id);
          if (!state || id <= state.lastId) continue;
          found.push({
            contactId: String(contact.id),
            email: contact.email ?? null,
            firstName: contact.first_name ?? null,
            lastName: contact.last_name ?? null,
            listId: String(list.id),
            listName: list.list_name ?? null
          });
        }
      }
      return {
        events: found
          .sort((a, b) => Number(a.contactId) - Number(b.contactId))
          .map(payload => ({ payload, idempotencyKey: payload.contactId })),
        updatedState: { lastId }
      };
    }
  })
  .build();

export let contactCreated = SlateTrigger.create(spec, {
  key: 'contact_created',
  name: 'Contact Created'
})
  .triggerGroup(contactEvents)
  .input(eventSchema)
  .output(eventSchema)
  .matches(() => true)
  .map(async ({ input }) => ({
    type: 'contact.created',
    id: input.contactId,
    output: input
  }))
  .build();
