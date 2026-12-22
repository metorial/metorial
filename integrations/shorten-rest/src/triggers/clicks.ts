import {
  assertNewPageToken,
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  seenEntryKey,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const overlap = 5 * 60_000;
const text = z.string().nullish();
const rowSchema = z.object({
  alias: z.string(),
  aliasId: text,
  createdAt: z.number().int().positive(),
  domain: text,
  destination: text,
  browser: text,
  os: text,
  country: text,
  referrer: text,
  userAgent: text
});
const pageSchema = z.object({ clicks: z.array(z.unknown()), lastId: text });
const stateSchema = z.object({
  through: z.number(),
  seen: z.array(z.tuple([z.string(), z.number()])),
  resume: z.object({ cursor: z.string(), floor: z.number(), top: z.number() }).optional()
});
const clickSchema = z.object({
  clickKey: z.string(),
  alias: z.string(),
  aliasId: z.string().nullable(),
  domain: z.string().nullable(),
  destination: z.string().nullable(),
  browser: z.string().nullable(),
  os: z.string().nullable(),
  country: z.string().nullable(),
  referrer: z.string().nullable(),
  userAgent: z.string().nullable(),
  clickedAt: z.string()
});

export const clickEvents = triggerGroup(spec, {
  key: 'click_events',
  name: 'Click Events',
  eventSchema: clickSchema
})
  .routingMatchers(async ctx => [{ connection: seenEntryKey(ctx.auth.token) }])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const state =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'The saved Shorten.REST click checkpoint is invalid.'
            );
      const client = new Client(ctx.auth.token);
      const resume = state?.resume;
      const floor = resume?.floor ?? (state ? state.through - overlap : 0);
      let top = resume?.top ?? state?.through ?? Date.now();
      let cursor = resume?.cursor;
      const seen = new Map(state?.seen);
      const events: { payload: z.infer<typeof clickSchema>; idempotencyKey: string }[] = [];
      let done = false;

      for (let page = 0; page < 10 && !done; page++) {
        const response = parseWithServiceError(
          pageSchema,
          await client.listRawClicks({ limit: 1000, lastId: cursor }),
          'Shorten.REST returned an invalid click page.'
        );
        for (const value of response.clicks) {
          const parsed = rowSchema.safeParse(value);
          if (!parsed.success) {
            ctx.warn('shortenrest_click_skipped');
            continue;
          }
          const row = parsed.data;
          const at = row.createdAt;
          if (at < floor) {
            done = true;
            break;
          }
          top = Math.max(top, at);
          // Click records carry no ID, so identity is derived from their contents.
          const key = seenEntryKey(
            JSON.stringify([row.domain, row.alias, at, row.userAgent, row.referrer])
          );
          if (seen.has(key)) continue;
          seen.set(key, at);
          if (!state) continue;
          events.push({
            idempotencyKey: key,
            payload: {
              clickKey: key,
              alias: row.alias,
              aliasId: row.aliasId ?? null,
              domain: row.domain ?? null,
              destination: row.destination ?? null,
              browser: row.browser ?? null,
              os: row.os ?? null,
              country: row.country ?? null,
              referrer: row.referrer ?? null,
              userAgent: row.userAgent ?? null,
              clickedAt: new Date(at).toISOString()
            }
          });
        }
        // The first poll only records a baseline from the newest page.
        if (!state || !response.lastId) done = true;
        else if (!done) {
          assertNewPageToken(new Set(cursor ? [cursor] : []), response.lastId, () => {
            throw createApiServiceError('Shorten.REST repeated a click cursor.');
          });
          cursor = response.lastId;
        }
      }

      const recent = [...seen]
        .filter(([, at]) => at >= (done ? top - overlap : floor))
        .sort(([, a], [, b]) => a - b)
        .slice(-5000);
      return {
        events,
        updatedState: done
          ? { through: top, seen: recent }
          : { through: state!.through, seen: recent, resume: { cursor: cursor!, floor, top } }
      };
    }
  })
  .build();

export const linkClicked = SlateTrigger.create(spec, {
  key: 'link_clicked',
  name: 'Link Clicked'
})
  .triggerGroup(clickEvents)
  .input(clickSchema)
  .output(clickSchema)
  .eventAttributes(['alias', 'domain', 'country'])
  .matches(payload => clickSchema.safeParse(payload).success)
  .map(async ({ input }) => ({ type: 'link.clicked', id: input.clickKey, output: input }))
  .build();
