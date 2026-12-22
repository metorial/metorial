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

const id = z.int().positive();
const overlap = 30 * 60 * 1000;
const pageSize = 1000;
const maximumPages = 10;
const maximumOffset = 100_000;
const maximumSeen = pageSize * maximumPages;
const timestamp = z.int().nonnegative();
const scanSchema = z.object({
  end: timestamp,
  position: z.object({ offset: z.int().positive(), leadId: id, createdAt: z.int() }).nullable()
});
type Scan = z.infer<typeof scanSchema>;
const stateSchema = z.object({
  teamId: id,
  activatedAt: timestamp,
  through: timestamp,
  seen: z.array(seenEntrySchema).max(maximumSeen),
  scan: scanSchema.nullish()
});
const leadSchema = z.object({
  id,
  email: z.string().nullish(),
  created_at: z.string(),
  first_name: z.string().nullish(),
  last_name: z.string().nullish(),
  company: z.string().nullish(),
  leads_list: z.object({ id }).nullish()
});
const pageSchema = z.object({
  data: z.object({ leads: z.array(leadSchema).max(pageSize) }),
  meta: z.object({ count: z.int().nonnegative() })
});
const eventSchema = z.object({
  teamId: id,
  leadId: id,
  email: z.string().nullable(),
  createdAt: z.iso.datetime(),
  firstName: z.string().nullable(),
  lastName: z.string().nullable(),
  company: z.string().nullable(),
  leadListId: id.nullable()
});
type LeadEvent = z.infer<typeof eventSchema>;
const eventId = (event: LeadEvent) => `${event.teamId}:${event.leadId}`;
const getTeam = async (client: Client) =>
  parseWithServiceError(
    id,
    (await client.getAccount()).team_id,
    'Hunter did not return a valid team identity.'
  );
const asDate = (time: number) => new Date(time).toISOString().slice(0, 10);
const createdTime = (value: string) => {
  const iso = value.replace(/^(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d(?:\.\d+)?) UTC$/, '$1T$2Z');
  if (!z.iso.datetime({ offset: true }).safeParse(iso).success)
    throw createApiServiceError('Hunter returned an invalid lead creation timestamp.');
  return Date.parse(iso);
};

export const leadEvents = triggerGroup(spec, {
  key: 'lead_events',
  name: 'Lead Events',
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const client = new Client(ctx.auth);
      const teamId = await getTeam(client);
      const now = Date.now();
      if (ctx.input.state == null) {
        parseWithServiceError(
          pageSchema,
          await client.listRecentlyCreatedLeads(asDate(now), asDate(now), 0),
          'Hunter returned an invalid lead page.'
        );
        return {
          events: [],
          updatedState: { teamId, activatedAt: now, through: now, seen: [] }
        };
      }
      const state = parseWithServiceError(
        stateSchema,
        ctx.input.state,
        'Invalid Hunter lead checkpoint.'
      );
      if (
        state.teamId !== teamId ||
        state.through < state.activatedAt ||
        state.through > now ||
        (state.scan && (state.scan.end <= state.through || state.scan.end > now))
      )
        throw createApiServiceError(
          'The lead checkpoint is invalid or belongs to a different Hunter team.'
        );
      if (now === state.through) return { events: [] };
      const start = Math.max(state.activatedAt, state.through - overlap);
      const { end } = state.scan ?? { end: now };
      const fromDate = asDate(start);
      // One day past the window, in case the date-only upper bound is exclusive.
      const toDate = asDate(end + 24 * 60 * 60 * 1000);
      const seen = new Map(state.seen.map(entry => [entry.key, entry]));
      const events: { payload: LeadEvent; idempotencyKey: string }[] = [];
      let position = state.scan?.position ?? null;
      const ids = new Set<number>(position ? [position.leadId] : []);
      const finish = (scan: Scan | null) => {
        const through = scan ? state.through : end;
        return {
          events,
          updatedState: {
            ...state,
            through,
            scan,
            seen: pruneSeenEntries(seen.values(), {
              cutoff: through - overlap,
              maxEntries: maximumSeen
            })
          }
        };
      };
      for (let pageIndex = 0; pageIndex < maximumPages; pageIndex++) {
        // Date-only filters include records outside our exact window. Page oldest first
        // and re-read the boundary row; new rows at the end need not reset the scan.
        const offset = position ? position.offset - 1 : 0;
        if (offset > maximumOffset)
          throw createApiServiceError(
            'Hunter lead polling reached the API offset limit. The checkpoint was not advanced.'
          );
        const page = parseWithServiceError(
          pageSchema,
          await client.listRecentlyCreatedLeads(fromDate, toDate, offset),
          'Hunter returned an invalid lead page.'
        );
        const { leads } = page.data;
        const anchor = leads[0];
        if (
          position &&
          (anchor?.id !== position.leadId ||
            createdTime(anchor.created_at) !== position.createdAt)
        ) {
          ctx.warn('hunter_leads_pagination_shifted');
          return finish({ end, position: null });
        }
        const nextOffset = offset + leads.length;
        if (nextOffset > page.meta.count)
          throw createApiServiceError(
            'Hunter lead results changed while paging. Retry without advancing the checkpoint.'
          );
        const unread = position ? leads.slice(1) : leads;
        let lastCreated = position?.createdAt;
        for (const lead of unread) {
          if (ids.has(lead.id))
            throw createApiServiceError('Hunter repeated a lead across pages.');
          ids.add(lead.id);
          const created = createdTime(lead.created_at);
          if (lastCreated !== undefined && created < lastCreated)
            throw createApiServiceError(
              'Hunter did not return leads in creation order. The checkpoint was not advanced.'
            );
          // All later rows are outside this exact window even when the API's
          // date-only upper bound still matches them.
          if (created > end) return finish(null);
          lastCreated = created;
          if (created < start || created <= state.activatedAt) continue;
          const payload = {
            teamId,
            leadId: lead.id,
            email: lead.email ?? null,
            createdAt: new Date(created).toISOString(),
            firstName: lead.first_name ?? null,
            lastName: lead.last_name ?? null,
            company: lead.company ?? null,
            leadListId: lead.leads_list?.id ?? null
          };
          const idempotencyKey = eventId(payload);
          const key = seenEntryKey(idempotencyKey);
          if (seen.has(key)) continue;
          seen.set(key, { key, at: created });
          events.push({ payload, idempotencyKey });
        }
        if (nextOffset === page.meta.count) return finish(null);
        const last = unread.at(-1);
        if (!last || lastCreated === undefined)
          throw createApiServiceError(
            'Hunter lead pagination made no progress. The checkpoint was not advanced.'
          );
        position = { offset: nextOffset, leadId: last.id, createdAt: lastCreated };
      }
      return finish({ end, position });
    }
  })
  .routingMatchers(async ({ auth }) => [{ teamId: await getTeam(new Client(auth)) }])
  .build();

export const leadCreated = SlateTrigger.create(spec, {
  key: 'lead_created',
  name: 'Lead Created'
})
  .triggerGroup(leadEvents)
  .input(eventSchema)
  .output(eventSchema)
  .eventAttributes(['teamId', 'leadId', 'leadListId'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input }) => ({ type: 'lead.created', id: eventId(input), output: input }))
  .build();
