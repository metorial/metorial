import { createHash } from 'node:crypto';
import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { BrowserlessClient } from '../lib/client';
import { spec } from '../spec';

const crawlId = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const terminal = z.enum(['completed', 'failed', 'cancelled']);
const datetime = z.iso.datetime({ offset: true });
const millis = z.number().int().min(0).max(8_640_000_000_000_000);
const pageCursor = z.string().min(1).max(4096);
const count = z.number().int().nonnegative();
const pageSchema = z.object({
  crawls: z
    .array(
      z.object({
        id: crawlId,
        status: z.enum(['in-progress', ...terminal.options]),
        total: count,
        completed: count,
        createdAt: datetime,
        completedAt: datetime.nullable()
      })
    )
    .max(100),
  nextCursor: pageCursor.nullable()
});
const stateSchema = z.object({
  connection: z.string().regex(/^[a-f0-9]{64}$/),
  since: millis,
  scan: z.object({ until: millis, cursor: pageCursor }).nullable()
});
const outputSchema = z.object({
  crawlId,
  status: terminal,
  totalPages: count,
  completedPages: count,
  createdAt: datetime,
  completedAt: datetime
});
const eventSchema = outputSchema.extend({ type: z.literal('crawl.finished') });
const connectionId = (region: string, token: string) =>
  createHash('sha256')
    .update(JSON.stringify([region, token]))
    .digest('hex');

export const crawlFinishes = triggerGroup(spec, {
  key: 'crawl_finishes',
  name: 'Crawl Finishes',
  description:
    'Check the connected Browserless account for crawls that reached a terminal status.',
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const connection = connectionId(ctx.config.region, ctx.auth.token);
      const now = Date.now();
      const state =
        ctx.input.state === null
          ? { connection, since: now, scan: null }
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'Invalid saved crawl checkpoint.'
            );
      if (state.connection !== connection || ctx.input.state === null) {
        return { events: [], updatedState: { connection, since: now, scan: null } };
      }

      const until = state.scan?.until ?? now - 60_000;
      if (until <= state.since) return { events: [] };
      if (until > now) throw createApiServiceError('Invalid crawl polling window.');
      const client = new BrowserlessClient({
        token: ctx.auth.token,
        region: ctx.config.region
      });
      let next = state.scan?.cursor ?? null;
      const cursors = new Set(next === null ? [] : [next]);
      const events = new Map<
        string,
        { payload: z.infer<typeof eventSchema>; idempotencyKey: string }
      >();

      // Do not stop at an older creation time: a long-running crawl can have finished recently.
      // https://docs.browserless.io/rest-apis/crawl#listing-all-crawls
      for (let pageNumber = 0; pageNumber < 4; pageNumber++) {
        const page = parseWithServiceError(
          pageSchema,
          await client.listCrawls({ limit: 100, cursor: next ?? undefined }),
          'Browserless returned an invalid crawl page.'
        );
        for (const crawl of page.crawls) {
          if (crawl.status === 'in-progress') continue;
          if (crawl.completedAt === null) {
            ctx.warn('browserless_crawl_completion_time_missing');
            continue;
          }
          const at = Date.parse(crawl.completedAt);
          if (at < state.since || at >= until) continue;
          const payload = {
            type: 'crawl.finished' as const,
            crawlId: crawl.id,
            status: crawl.status,
            totalPages: crawl.total,
            completedPages: crawl.completed,
            createdAt: crawl.createdAt,
            completedAt: crawl.completedAt
          };
          events.set(crawl.id, { payload, idempotencyKey: crawl.id });
        }
        next = page.nextCursor;
        if (next === null) break;
        if (cursors.has(next))
          throw createApiServiceError('Browserless repeated a crawl cursor.');
        cursors.add(next);
      }

      return {
        events: Array.from(events.values()),
        updatedState:
          next === null
            ? { connection, since: until, scan: null }
            : { ...state, scan: { until, cursor: next } }
      };
    }
  })
  .routingMatchers(async ctx => [
    { connection: connectionId(ctx.config.region, ctx.auth.token) }
  ])
  .build();

export const crawlFinished = SlateTrigger.create(spec, {
  key: 'crawl_finished',
  name: 'Crawl Finished',
  description: 'Fires when a Browserless crawl completes, fails, or is cancelled.'
})
  .triggerGroup(crawlFinishes)
  .input(eventSchema)
  .output(outputSchema)
  .eventAttributes(['crawlId', 'status'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input: { type, ...output } }) => ({ type, id: output.crawlId, output }))
  .build();
