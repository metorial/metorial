import { parseWithServiceError, SlateTrigger, triggerGroup } from 'slates';
import { z } from 'zod';
import { Client, invalid, pagination, records } from '../lib/client';
import { spec } from '../spec';

const limit = 100;
const contactId = z.string().regex(/^[1-9]\d{0,19}$/);
const stamp = z.string().datetime({ offset: true });
const selection = z.object({
  contactIds: z
    .array(contactId)
    .min(1)
    .max(limit)
    .describe(
      'Monitor up to 100 ZoomInfo contact IDs. Use Search Contacts to find the contacts you want to monitor.'
    )
});
const sourceRecord = z.object({
  id: contactId,
  type: z.literal('Contact'),
  attributes: z.object({
    lastUpdatedDate: stamp.nullish(),
    firstName: z.string().nullish(),
    lastName: z.string().nullish(),
    jobTitle: z.string().nullish(),
    company: z
      .object({ id: z.number().int().positive(), name: z.string().nullish() })
      .nullish()
  })
});
const stateSchema = z.object({
  records: z.array(z.object({ id: contactId, at: stamp })).max(limit)
});
const eventSchema = z.object({
  contactId,
  lastUpdatedAt: stamp,
  firstName: z.string().nullish(),
  lastName: z.string().nullish(),
  jobTitle: z.string().nullish(),
  companyId: z.number().int().positive().optional(),
  companyName: z.string().nullish()
});
type ContactEvent = z.infer<typeof eventSchema>;
const eventId = (event: ContactEvent) => `${event.contactId}:${event.lastUpdatedAt}`;

export const contactEvents = triggerGroup(spec, {
  key: 'contacts',
  name: 'Contact Updates',
  description: 'Watch selected ZoomInfo contacts for updates to their profiles.',
  selectionSchema: selection,
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const { contactIds } = parseWithServiceError(
        selection,
        ctx.input.selection,
        'Select ZoomInfo contact IDs to monitor.'
      );
      const client = Client.fromContext(ctx);
      if (client.apiVersion !== 'new')
        throw invalid('Contact updates require a current ZoomInfo GTM API connection.');
      const state = parseWithServiceError(
        stateSchema.nullable(),
        ctx.input.state ?? null,
        'The ZoomInfo contact checkpoint is invalid.'
      );
      const targets = new Set(contactIds);
      const known = new Map(
        (state?.records ?? [])
          .filter(record => targets.has(record.id))
          .map(row => [row.id, row.at])
      );
      // Search leaves out board members unless asked, so a selected one would never be seen.
      // https://docs.gtm.ai/openapi/openapi-data-v1.yaml
      const response = await client.searchContacts(
        { personId: [...targets].join(','), boardMember: 'include' },
        1,
        limit
      );
      const data = records(response);
      const { totalResults, totalPages } = pagination(response);
      if (
        (totalPages ?? 0) > 1 ||
        (totalResults ?? 0) > data.length ||
        data.length > targets.size
      )
        throw invalid('ZoomInfo returned an incomplete contact search.');
      const received = new Set<string>();
      const events: { payload: ContactEvent; idempotencyKey: string }[] = [];
      for (const raw of data) {
        const row = parseWithServiceError(
          sourceRecord,
          raw,
          'ZoomInfo returned an invalid contact.'
        );
        if (!targets.has(row.id) || received.has(row.id))
          throw invalid('ZoomInfo returned an unexpected contact.');
        received.add(row.id);
        const { lastUpdatedDate, firstName, lastName, jobTitle, company } = row.attributes;
        if (!lastUpdatedDate) continue;
        const lastUpdatedAt = new Date(lastUpdatedDate).toISOString();
        const old = known.get(row.id);
        if (old && Date.parse(lastUpdatedAt) <= Date.parse(old)) continue;
        known.set(row.id, lastUpdatedAt);
        if (old) {
          const payload = {
            contactId: row.id,
            lastUpdatedAt,
            firstName,
            lastName,
            jobTitle,
            companyId: company?.id,
            companyName: company?.name
          };
          events.push({ payload, idempotencyKey: eventId(payload) });
        }
      }
      return {
        events,
        updatedState: { records: [...known].map(([id, at]) => ({ id, at })) }
      };
    }
  })
  // Each poll stays on its connection. Contact IDs are global, not tenant routing identifiers.
  .routingMatchers(async () => [])
  .build();

export const contactUpdated = SlateTrigger.create(spec, {
  key: 'contact_updated',
  name: 'Contact Updated',
  description:
    'Fires when the latest update timestamp advances for a selected ZoomInfo contact.'
})
  .triggerGroup(contactEvents)
  .input(eventSchema)
  .output(eventSchema)
  .eventAttributes(['contactId', 'companyId'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input }) => ({ id: eventId(input), type: 'contact.updated', output: input }))
  .build();
