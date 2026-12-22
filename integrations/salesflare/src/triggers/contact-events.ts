import {
  createApiServiceError,
  parseWithServiceError,
  pruneSeenEntries,
  SlateTrigger,
  seenEntryKey,
  seenEntrySchema,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const minute = 60_000;
const overlap = 2 * minute;
const pageSize = 100;
const maxPages = 50;
const maxSeen = pageSize * maxPages;
const id = z.number().int().positive();
const identitySchema = z.object({ teamId: id, userId: id });
const stateSchema = identitySchema
  .extend({
    startedAt: z.number().int().nonnegative(),
    through: z.number().int().nonnegative(),
    seen: z.array(seenEntrySchema).max(maxSeen),
    pending: z
      .object({
        from: z.number().int().nonnegative(),
        until: z.number().int().nonnegative(),
        end: z.number().int().nonnegative()
      })
      .optional()
  })
  .refine(
    ({ startedAt, through, pending }) =>
      startedAt <= through &&
      (!pending ||
        (pending.from >= startedAt &&
          pending.from <= through &&
          pending.from < pending.until &&
          pending.until <= pending.end &&
          pending.end > through))
  );
const date = z.string().datetime({ offset: true });
const contact = z.object({
  id,
  name: z.string().nullish(),
  email: z.string().nullish(),
  creation_date: date.nullish(),
  modification_date: date.nullish(),
  account: z.object({ id }).nullish(),
  archived: z.boolean().optional()
});
const output = z.object({
  contactId: id,
  accountId: id.optional(),
  name: z.string().nullish(),
  email: z.string().nullish(),
  createdAt: date.nullish(),
  observedAt: date,
  archived: z.boolean().optional()
});
const eventSchema = output.extend({
  type: z.enum(['contact.created', 'contact.updated'])
});
type ContactEvent = z.infer<typeof eventSchema>;
const eventId = (event: ContactEvent) =>
  `${event.type}:${event.contactId}:${event.observedAt}`;

const pollingIdentity = async (client: Client, auth: { teamId?: number; userId?: number }) => {
  const saved = identitySchema.safeParse(auth);
  if (saved.success) return saved.data;
  const me = parseWithServiceError(
    z.object({ id, team: z.object({ id }) }),
    await client.getMe(),
    'Salesflare returned an invalid connection identity.'
  );
  return { teamId: me.team.id, userId: me.id };
};

export const contactEvents = triggerGroup(spec, {
  key: 'contacts',
  name: 'Contact Events',
  description: 'Watch for newly created contacts and changes to existing contacts.',
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const client = new Client(ctx.auth.token);
      const who = await pollingIdentity(client, ctx.auth);
      const previous = parseWithServiceError(
        stateSchema.nullable(),
        ctx.input.state ?? null,
        'The Salesflare contact checkpoint is invalid.'
      );
      const now = Date.now();
      const end = previous?.pending?.end ?? now - minute;
      if (!previous || who.teamId !== previous.teamId || who.userId !== previous.userId)
        return {
          events: [],
          updatedState: { ...who, startedAt: now, through: now, seen: [] }
        };
      if (previous.through >= end) return { events: [] };

      const from =
        previous.pending?.from ?? Math.max(previous.startedAt, previous.through - overlap);
      const until = previous.pending?.until ?? end;
      const seen = new Map(previous.seen.map(entry => [entry.key, entry]));
      const events: { payload: ContactEvent; idempotencyKey: string }[] = [];

      // Separate creation and modification windows so a contact created with a null
      // modification date still appears, and a later edit doesn't mask its creation.
      for (const kind of ['creation', 'modification'] as const) {
        let complete = false;
        let boundary: z.infer<typeof contact> | undefined;
        for (let page = 0; page < maxPages; page++) {
          const records = await client.listMyContacts({
            [`${kind}_after`]: new Date(from - 1).toISOString(),
            [`${kind}_before`]: new Date(until).toISOString(),
            includeArchived: true,
            order_by: ['id'],
            limit: pageSize,
            // Re-read the preceding page's last row to detect offset drift.
            offset: page * (pageSize - 1)
          });
          const rows = parseWithServiceError(
            z.array(contact).max(pageSize),
            records,
            'Salesflare returned an invalid contact page.'
          );
          if (boundary) {
            const first = rows.shift();
            if (
              !first ||
              first.id !== boundary.id ||
              first.creation_date !== boundary.creation_date ||
              first.modification_date !== boundary.modification_date
            )
              throw createApiServiceError(
                'The Salesflare contact list changed during pagination.'
              );
          }
          for (const row of rows) {
            if (boundary && row.id <= boundary.id)
              throw createApiServiceError('Salesflare returned contacts out of ID order.');
            boundary = row;
            const created = Date.parse(row.creation_date ?? '');
            const at = kind === 'creation' ? created : Date.parse(row.modification_date ?? '');
            if (!Number.isFinite(at) || at < from || at >= until || at < previous.startedAt)
              continue;
            if (kind === 'modification' && at <= created) continue;
            const payload: ContactEvent = {
              type: kind === 'creation' ? 'contact.created' : 'contact.updated',
              contactId: row.id,
              accountId: row.account?.id,
              name: row.name,
              email: row.email,
              createdAt: row.creation_date,
              observedAt: new Date(at).toISOString(),
              archived: row.archived
            };
            const idempotencyKey = eventId(payload);
            const key = seenEntryKey(idempotencyKey);
            if (seen.has(key)) continue;
            seen.set(key, { key, at });
            events.push({ payload, idempotencyKey });
          }
          if (records.length < pageSize) {
            complete = true;
            break;
          }
        }
        if (!complete) {
          if (until - from === 1)
            throw createApiServiceError(
              'The Salesflare contact list exceeds capacity at one timestamp.'
            );
          // Split the current slice without committing tentative events or moving the watermark.
          return {
            events: [],
            updatedState: {
              ...previous,
              pending: { from, until: from + Math.floor((until - from) / 2), end }
            }
          };
        }
      }

      const through = Math.max(previous.through, until);
      return {
        events,
        updatedState: {
          ...who,
          startedAt: previous.startedAt,
          through,
          // Grow successful slices so a short dense burst does not make the rest
          // of the backlog crawl at the smallest interval.
          ...(until < end && {
            pending: { from: until, until: Math.min(end, until + 2 * (until - from)), end }
          }),
          seen: pruneSeenEntries(seen.values(), {
            cutoff: through - overlap,
            maxEntries: maxSeen,
            onOverflow: () => ctx.warn('salesflare_contact_overlap_capacity')
          })
        }
      };
    }
  })
  .routingMatchers(async ctx => [await pollingIdentity(new Client(ctx.auth.token), ctx.auth)])
  .build();

const contactTrigger = (
  key: 'contact_created' | 'contact_updated',
  name: string,
  type: ContactEvent['type']
) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(contactEvents)
    .input(eventSchema)
    .output(output)
    .eventAttributes(['contactId', 'accountId', 'archived'])
    .matches(payload => {
      const event = eventSchema.safeParse(payload);
      return event.success && event.data.type === type;
    })
    .map(async ({ input: { type, ...data } }) => ({
      type,
      id: eventId({ type, ...data }),
      output: data
    }))
    .build();

export const contactCreated = contactTrigger(
  'contact_created',
  'Contact Created',
  'contact.created'
);
export const contactUpdated = contactTrigger(
  'contact_updated',
  'Contact Updated',
  'contact.updated'
);
