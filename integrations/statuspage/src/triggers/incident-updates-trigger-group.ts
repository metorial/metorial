import { setTimeout as delay } from 'node:timers/promises';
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

const text = z.string().min(1);
const pageId = z.string().regex(/^[A-Za-z0-9_-]+$/);
const selectionSchema = z.object({
  pageId: pageId.describe('Statuspage page ID. Use List Pages to find an accessible page.')
});
const eventSchema = z.object({
  pageId,
  incidentId: text,
  incidentName: text,
  updateId: text,
  status: text,
  createdAt: text,
  body: z.string().optional(),
  incidentUrl: z.string().optional()
});
const checkpoint = z
  .object({
    pageId,
    started: z.number().int().nonnegative(),
    through: z.number().int().nonnegative(),
    seen: z.array(seenEntrySchema).max(4000),
    scan: z
      .object({
        until: z.number().int().nonnegative(),
        nextPage: z.number().int().positive()
      })
      .optional()
  })
  .refine(
    value =>
      value.started <= value.through && (!value.scan || value.scan.until > value.through)
  );
const keyOf = (event: z.infer<typeof eventSchema>) =>
  `${event.pageId}:${event.incidentId}:${event.updateId}`;
const overlap = 30 * 60_000;
const pageBudget = 20;
const pageSize = 100;

// https://developer.statuspage.io/#operation/getPagesPageIdIncidents
export const incidentUpdates = triggerGroup(spec, {
  key: 'incident_updates',
  name: 'Incident Updates',
  description: 'Watch new updates posted to incidents on a Statuspage page.',
  selectionSchema,
  eventSchema
})
  .selectionOptions({
    pageId: {
      list: async ctx => {
        if (ctx.input.pageToken !== null)
          throw createApiServiceError('Invalid Statuspage page discovery token.');
        if (!ctx.auth?.token)
          throw createApiServiceError('Connect a Statuspage API key to choose a page.');
        const pages = await new Client(ctx.auth).listPages();
        const query = ctx.input.query?.trim().toLowerCase();
        const options = new Map<string, { value: string; label: string }>();
        for (const page of pages) {
          if (!pageId.safeParse(page.id).success) continue;
          const label = page.name || page.subdomain || page.id;
          if (!query || `${label} ${page.id}`.toLowerCase().includes(query))
            options.set(page.id, { value: page.id, label });
        }
        return { options: [...options.values()], nextPageToken: null };
      }
    }
  })
  .routingMatchers(async ctx => {
    if (!ctx.auth?.token) return [];
    return (await new Client(ctx.auth).listPages()).map(page => ({ pageId: page.id }));
  })
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      if (!ctx.auth?.token)
        throw createApiServiceError('Connect a Statuspage API key to watch incident updates.');
      const { pageId } = parseWithServiceError(
        selectionSchema,
        ctx.input.selection,
        'Select an accessible Statuspage page.'
      );
      const client = new Client({ token: ctx.auth.token, pageId });
      const state =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              checkpoint,
              ctx.input.state,
              'Invalid saved Statuspage incident checkpoint.'
            );
      const now = Date.now();
      if (!state || state.pageId !== pageId) {
        const page = await client.getPage();
        if (page.id !== pageId)
          throw createApiServiceError('Statuspage returned a different page.');
        return { events: [], updatedState: { pageId, started: now, through: now, seen: [] } };
      }
      const scan = state.scan ?? { until: now, nextPage: 1 };
      if (scan.until <= state.through) return { events: [] };
      const since = Math.max(state.started, state.through - overlap);
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      const seen = new Map(state.seen.map(entry => [entry.key, entry]));
      let completed = false;
      // Re-read the preceding page to catch small shifts across an offset boundary.
      const firstPage = Math.max(1, scan.nextPage - 1);
      let page = firstPage;
      for (; page < firstPage + pageBudget; page++) {
        // The Manage API allows one request per second per token.
        if (page > firstPage) await delay(1100);
        const incidents = await client.listIncidents({ page, limit: pageSize });
        for (const incident of incidents) {
          for (const update of incident.incident_updates ?? []) {
            const at = Date.parse(update.created_at ?? '');
            if (!Number.isFinite(at))
              throw createApiServiceError(
                'Statuspage returned an incident update without a valid creation timestamp.'
              );
            if (at < since || at >= scan.until) continue;
            const payload = {
              pageId,
              incidentId: incident.id,
              incidentName: incident.name,
              updateId: update.id,
              status: update.status,
              createdAt: new Date(at).toISOString(),
              body: update.body,
              incidentUrl: incident.shortlink
            };
            const idempotencyKey = keyOf(payload);
            const key = seenEntryKey(idempotencyKey);
            if (seen.has(key)) continue;
            seen.set(key, { key, at });
            events.push({ payload, idempotencyKey });
          }
        }
        if (incidents.length < pageSize) {
          completed = true;
          break;
        }
      }
      const through = completed ? scan.until : state.through;
      events.sort(
        (a, b) =>
          a.payload.createdAt.localeCompare(b.payload.createdAt) ||
          a.idempotencyKey.localeCompare(b.idempotencyKey)
      );
      return {
        events,
        updatedState: {
          pageId,
          started: state.started,
          through,
          ...(!completed && { scan: { until: scan.until, nextPage: page } }),
          seen: pruneSeenEntries(seen.values(), {
            cutoff: through - overlap,
            maxEntries: 4000,
            onOverflow: dropped =>
              ctx.warn(`statuspage_incident_update_dedup_limit: ${dropped}`)
          })
        }
      };
    }
  })
  .build();

export const incidentUpdatePosted = SlateTrigger.create(spec, {
  key: 'incident_update_posted',
  name: 'Incident Update Posted'
})
  .triggerGroup(incidentUpdates)
  .input(eventSchema)
  .output(eventSchema)
  .matches(payload => eventSchema.safeParse(payload).success)
  .eventAttributes(['pageId', 'incidentId', 'status'])
  .map(async ctx => ({
    type: 'incident.update_posted',
    id: keyOf(ctx.input),
    output: ctx.input
  }))
  .build();
