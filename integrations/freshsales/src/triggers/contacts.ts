import { SlateTrigger, triggerGroup } from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { freshsalesServiceError } from '../lib/errors';
import { spec } from '../spec';

const id = z.number().int().positive();
const contact = z.object({
  id,
  display_name: z.string().nullish(),
  created_at: z.string().datetime({ offset: true })
});
const selection = z.object({ viewId: id.describe('Contact view to monitor') });
const event = contact.extend({ viewId: id, eventId: z.string().min(1) });
const window = z
  .object({
    through: z.number().int(),
    page: z.number().int().min(1).max(500),
    boundary: contact.pick({ id: true, created_at: true }).optional()
  })
  .refine(({ page, boundary }) => (page === 1) === (boundary === undefined));
const checkpoint = z.object({
  account: z.string(),
  viewId: id,
  after: z.number().int(),
  window: window.optional()
});
const pageSize = 25;
const pageBudget = 10;
// New rows push older ones to later pages, which is safe. A tail that moved
// up means a removal may have hidden an unread row.
type Position = Pick<z.infer<typeof contact>, 'id' | 'created_at'>;
const movedUp = (before: Position[], now: Position[]) => {
  const tail = before.at(-1);
  if (!tail) return false;
  const last = now.at(-1);
  if (!last) return true;
  const difference = Date.parse(last.created_at) - Date.parse(tail.created_at);
  if (difference !== 0) return difference < 0;
  if (last.id === tail.id) return false;
  return now.some(row => row.id === tail.id) || !before.some(row => row.id === last.id);
};

// https://developers.freshworks.com/crm/api/#list_all_contacts
export const contactEvents = triggerGroup(spec, {
  key: 'contact_events',
  name: 'Contact Events',
  description: 'Watch for newly created contacts visible in a Freshsales contact view.',
  selectionSchema: selection,
  eventSchema: event
})
  .selectionOptions({
    viewId: {
      list: async ctx => {
        if (ctx.input.pageToken != null) {
          throw freshsalesServiceError('Invalid Freshsales contact view page token.');
        }
        const client = new Client({ ...ctx.config, token: ctx.auth.token });
        const result = z
          .array(z.object({ id, name: z.string().min(1) }))
          .safeParse(await client.getContactFilters());
        if (!result.success) throw freshsalesServiceError('Invalid Freshsales contact views.');
        const query = ctx.input.query?.trim().toLowerCase();
        const views = [...new Map(result.data.map(view => [view.id, view])).values()];
        return {
          options: views
            .filter(view => !query || view.name.toLowerCase().includes(query))
            .map(view => ({ value: view.id, label: view.name })),
          nextPageToken: null
        };
      }
    }
  })
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const selected = selection.safeParse(ctx.input.selection);
      if (!selected.success) throw freshsalesServiceError('Select a Freshsales contact view.');
      const { viewId } = selected.data;
      const domain = ctx.config.domain.toLowerCase();
      const account = `${domain}:${ctx.config.apiVersion}`;
      const client = new Client({ ...ctx.config, domain, token: ctx.auth.token });
      const read = async (page: number) => {
        const { contacts } = await client.listContacts(viewId, {
          page,
          sort: 'created_at',
          sortType: 'desc',
          requireContacts: true
        });
        const result = contact.array().max(pageSize).safeParse(contacts);
        if (!result.success) throw freshsalesServiceError('Invalid Freshsales contact list.');
        return result.data;
      };
      if (ctx.input.state == null) {
        const after = Date.now();
        await read(1);
        return { events: [], updatedState: { account, viewId, after } };
      }
      const parsed = checkpoint.safeParse(ctx.input.state);
      if (
        !parsed.success ||
        parsed.data.account !== account ||
        parsed.data.viewId !== viewId
      ) {
        throw freshsalesServiceError(
          'Invalid Freshsales contact checkpoint for this account and view.'
        );
      }
      const { after } = parsed.data;
      const active = parsed.data.window ?? {
        through: Date.now() - 120_000,
        page: 1,
        boundary: undefined
      };
      if (active.through <= after) return { events: [] };
      let start = active.page;
      const boundaryMatches = async () =>
        !movedUp(active.boundary ? [active.boundary] : [], await read(active.page - 1));
      if (start > 1 && !(await boundaryMatches())) {
        ctx.warn('freshsales_contact_page_boundary_moved');
        start = 1;
      }
      const replay = () => {
        ctx.warn('freshsales_contact_page_boundary_moved');
        return {
          events: [],
          updatedState: {
            account,
            viewId,
            after,
            window: { through: active.through, page: 1 }
          }
        };
      };
      const events = new Map<
        string,
        { payload: z.infer<typeof event>; idempotencyKey: string }
      >();
      const scanned: { page: number; rows: z.infer<typeof contact>[] }[] = [];
      let complete = false;
      let boundary = active.boundary;
      let previous = Number.POSITIVE_INFINITY;
      for (let page = start; page < start + pageBudget; page++) {
        const rows = await read(page);
        scanned.push({ page, rows });
        for (const row of rows) {
          const created = Date.parse(row.created_at);
          if (created > previous)
            throw freshsalesServiceError('Freshsales returned contacts out of order.');
          previous = created;
          if (created <= after || created > active.through) continue;
          const eventId = `freshsales:${account}:contact.created:${row.id}`;
          events.set(eventId, {
            payload: { ...row, viewId, eventId },
            idempotencyKey: eventId
          });
        }
        if (rows.length < pageSize || previous <= after) {
          complete = true;
          break;
        }
        if (page === 500)
          throw freshsalesServiceError(
            'Freshsales contact polling reached its page safety limit.'
          );
        const tail = rows.at(-1);
        if (tail) boundary = { id: tail.id, created_at: tail.created_at };
      }
      // Re-read in reverse before publishing: a deletion before an offset can
      // move an unread row to a page we already scanned.
      for (const { page, rows } of scanned.reverse()) {
        if (movedUp(rows, await read(page))) return replay();
      }
      if (start > 1 && !(await boundaryMatches())) return replay();
      return {
        events: [...events.values()],
        updatedState: complete
          ? { account, viewId, after: active.through }
          : {
              account,
              viewId,
              after,
              window: { through: active.through, page: start + pageBudget, boundary }
            }
      };
    }
  })
  .routingMatchers(async ctx => [
    { domain: ctx.config.domain.toLowerCase(), apiVersion: ctx.config.apiVersion }
  ])
  .build();

export const contactCreated = SlateTrigger.create(spec, {
  key: 'contact_created',
  name: 'Contact Created',
  description: 'Runs when a new contact is visible in the selected Freshsales view.'
})
  .triggerGroup(contactEvents)
  .input(event)
  .output(
    z.object({
      contactId: id,
      viewId: id,
      name: z.string().nullable(),
      createdAt: z.string().datetime({ offset: true })
    })
  )
  .eventAttributes(['contactId', 'viewId'])
  .matches(value => event.safeParse(value).success)
  .map(async ({ input }) => ({
    type: 'contact.created',
    id: input.eventId,
    output: {
      contactId: input.id,
      viewId: input.viewId,
      name: input.display_name ?? null,
      createdAt: input.created_at
    }
  }))
  .build();
