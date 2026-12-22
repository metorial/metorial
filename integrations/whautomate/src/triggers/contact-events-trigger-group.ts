import {
  createApiServiceError,
  pruneSeenEntries,
  SlateTrigger,
  seenEntryKey,
  seenEntrySchema,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const pageSize = 100;
const pageLimit = 5;
const overlapMs = 45 * 60_000;
const seenLimit = 2000;
const text = z.string().min(1);
const locations = z.array(z.object({ id: text })).max(pageSize);
const contacts = z
  .array(
    z.object({
      id: text,
      name: z.string().nullish(),
      channel: z.string().nullish(),
      phoneNumber: z.string().nullish(),
      location: z.object({ id: text, title: z.string().nullish() }),
      createdAt: z.string().datetime({ offset: true })
    })
  )
  .max(pageSize);
const millis = z.number().int().nonnegative();
const scanSchema = z.object({
  until: millis,
  page: z.number().int().positive(),
  anchorId: text
});
const checkpoint = z
  .object({
    started: millis,
    through: millis.optional(),
    scan: scanSchema.optional(),
    seen: z.array(seenEntrySchema).max(seenLimit)
  })
  .refine(({ started, through, scan }) =>
    through === undefined ? !scan : started <= through && (!scan || through < scan.until)
  );
const eventSchema = z.object({
  contactId: text,
  locationId: text,
  createdAt: text,
  name: z.string().optional(),
  locationName: z.string().optional(),
  channel: text.optional(),
  phoneNumber: text.optional()
});
const keyOf = (event: z.infer<typeof eventSchema>) => event.contactId;

export const contactEvents = triggerGroup(spec, {
  key: 'contact_events',
  name: 'Contact Events',
  description: 'Watches for newly created contacts across the connected Whautomate account.',
  eventSchema
})
  .routingMatchers(async ctx => {
    if (!ctx.auth?.token) return [];
    const client = new Client({ token: ctx.auth.token, apiHost: ctx.config.apiHost });
    const ids = new Set<string>();
    for (let page = 1; page <= 10; page++) {
      const parsed = locations.safeParse(await client.listLocations({ page, pageSize }));
      if (!parsed.success)
        throw createApiServiceError('Whautomate returned an invalid location list.');
      for (const row of parsed.data) ids.add(row.id);
      if (parsed.data.length < pageSize) return [...ids].map(locationId => ({ locationId }));
    }
    throw createApiServiceError('Whautomate location discovery exceeded ten pages.');
  })
  .polling({
    intervalSeconds: 900,
    async pollEvents(ctx) {
      if (!ctx.auth?.token)
        throw createApiServiceError('Connect a Whautomate API key to watch contacts.');
      const saved = checkpoint.safeParse(ctx.input.state);
      if (ctx.input.state != null && !saved.success)
        throw createApiServiceError('The saved Whautomate contact checkpoint is invalid.');
      const now = Date.now();
      const started = saved.data?.started ?? now;
      // Older checkpoints only have `started`; resume from activation instead of guessing
      // which later contacts were fully scanned.
      const through = saved.data?.through ?? started;
      const until = saved.data?.scan?.until ?? now;
      const since = Math.max(started, through - overlapMs);
      if (saved.success && until <= through) return { events: [] };
      const seen = new Map(
        saved.data?.seen.filter(entry => entry.at >= since).map(entry => [entry.key, entry])
      );
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      const client = new Client({ token: ctx.auth.token, apiHost: ctx.config.apiHost });
      let page = saved.data?.scan?.page ?? 1;
      let anchorId = saved.data?.scan?.anchorId;
      let continuation: z.infer<typeof scanSchema> | undefined;
      let complete = false;
      for (let read = 0; read < pageLimit; read++) {
        const response = contacts.safeParse(await client.searchContacts({ page, pageSize }));
        if (!response.success)
          throw createApiServiceError('Whautomate returned an invalid contact page.');
        if (!saved.success)
          return { events: [], updatedState: { started, through, seen: [] } };

        if (anchorId && !response.data.some(row => row.id === anchorId)) {
          // Offset pages are not snapshots. A missing anchor means reading the following page
          // could skip records, so restart the same window and retain the deduplication state.
          ctx.warn('whautomate_poll_contact_scan_restarted');
          page = 1;
          anchorId = undefined;
          continue;
        }
        anchorId = undefined;

        let reachedOlderRows = false;
        let previousAt = Number.POSITIVE_INFINITY;
        for (const row of response.data) {
          const at = Date.parse(row.createdAt);
          if (!Number.isFinite(at) || at > previousAt)
            throw createApiServiceError('Whautomate contacts were not ordered newest first.');
          previousAt = at;
          if (at < since) {
            reachedOlderRows = true;
            continue;
          }
          if (at >= until) continue;
          const payload = {
            contactId: row.id,
            locationId: row.location.id,
            createdAt: row.createdAt,
            name: row.name ?? undefined,
            locationName: row.location.title ?? undefined,
            channel: row.channel || undefined,
            phoneNumber: row.phoneNumber || undefined
          };
          const idempotencyKey = keyOf(payload);
          const key = seenEntryKey(idempotencyKey);
          if (seen.has(key)) continue;
          seen.set(key, { key, at });
          // Recognize a retained dedup entry from the prior location-scoped poller.
          if (seen.has(seenEntryKey(JSON.stringify([row.location.id, row.id])))) continue;
          events.push({ payload, idempotencyKey });
        }
        const tail = response.data.at(-1);
        if (response.data.length < pageSize || reachedOlderRows || !tail) {
          complete = true;
          break;
        }
        continuation = { until, page, anchorId: tail.id };
        page++;
      }
      if (!complete) ctx.warn('whautomate_poll_contact_window_pending');
      const completedThrough = complete ? until : through;
      events.reverse();
      return {
        events,
        updatedState: {
          started,
          through: completedThrough,
          ...(!complete && continuation ? { scan: continuation } : {}),
          seen: pruneSeenEntries(seen.values(), {
            cutoff: Math.max(started, completedThrough - overlapMs),
            maxEntries: seenLimit,
            onOverflow: () => ctx.warn('whautomate_poll_contact_dedup_limit')
          })
        }
      };
    }
  })
  .build();

export const contactCreated = SlateTrigger.create(spec, {
  key: 'contact_created',
  name: 'Contact Created'
})
  .triggerGroup(contactEvents)
  .input(eventSchema)
  .output(eventSchema)
  .matches(payload => eventSchema.safeParse(payload).success)
  .eventAttributes(['locationId', 'contactId', 'channel'])
  .map(async ({ input }) => ({ type: 'contact.created', id: keyOf(input), output: input }))
  .build();
