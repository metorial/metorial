import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { activityRow, alertRow, pageId, timestamp } from '../lib/event-schemas';
import { spec } from '../spec';

const intervalSeconds = 900;
const visibilityDelay = 120;
const maxWindowSeconds = 3_600;
const maxPages = 10;
const testRetention = 86_400;
const epoch = () => Math.floor(Date.now() / 1000);
const checkpoint = z.object({ from: timestamp });
const windowEnd = (from: number, now: number) =>
  Math.min(from + maxWindowSeconds, now - visibilityDelay);
const clientFor = (auth: { token: string }) => new Client(auth);
const routingMatchers = async ({ auth }: { auth: { token: string } }) => {
  const { userId } = await clientFor(auth).getAccountStatus();
  if (!userId) throw createApiServiceError('GTmetrix did not return an account ID.');
  return [{ userId }];
};
const pageIndex = z.number().int().positive();
const testEventKinds = ['test_completed', 'test_failed'] as const;
const testEventSchema = z.object({
  kind: z.enum(testEventKinds),
  occurredAt: timestamp,
  test: activityRow
});
const testEventId = ({ kind, test }: z.infer<typeof testEventSchema>) => `${kind}:${test.id}`;
const testOutput = z.object({
  testId: z.string(),
  state: activityRow.shape.attributes.shape.state,
  source: activityRow.shape.attributes.shape.source,
  pageId: pageId.nullish(),
  reportId: z.string().nullish(),
  url: z.string().nullish(),
  occurredAt: timestamp,
  error: z.string().nullish(),
  test: activityRow
});

export const testEvents = triggerGroup(spec, {
  key: 'test_events',
  name: 'Test Events',
  description: 'Watch finished GTmetrix API, on-demand, and monitored tests.',
  eventSchema: testEventSchema
})
  .polling({
    intervalSeconds,
    pollEvents: async ctx => {
      const now = epoch();
      if (ctx.input.state == null) return { events: [], updatedState: { from: now } };
      const state = parseWithServiceError(
        checkpoint,
        ctx.input.state,
        'Invalid saved GTmetrix test checkpoint.'
      );
      const from = Math.max(state.from, now - testRetention);
      if (from > state.from) ctx.warn('gtmetrix_test_retention_exceeded');
      const until = windowEnd(from, now);
      if (until <= from) return { events: [] };
      const client = clientFor(ctx.auth);
      const events = new Map<string, z.infer<typeof testEventSchema>>();
      for (let page = 1; page <= maxPages; page++) {
        const batch = await client.listFinishedTests(from, until, page);
        if (batch.meta.curr_page !== page)
          throw createApiServiceError('GTmetrix returned an unexpected test page.');
        for (const test of batch.data) {
          const occurredAt = test.attributes.finished;
          if (occurredAt == null || occurredAt <= from || occurredAt > until) {
            throw createApiServiceError(
              'GTmetrix returned test activity outside the requested window.'
            );
          }
          const state = test.attributes.state;
          const kind =
            state === 'error'
              ? 'test_failed'
              : state === 'completed'
                ? 'test_completed'
                : null;
          if (!kind)
            throw createApiServiceError(
              'GTmetrix returned a finished timestamp for a non-terminal test.'
            );
          const event: z.infer<typeof testEventSchema> = { kind, occurredAt, test };
          events.set(testEventId(event), event);
        }
        if (!batch.links?.next) break;
        if (page === maxPages)
          throw createApiServiceError(
            'GTmetrix test polling exceeded 10 pages for one activity window.'
          );
      }
      return {
        events: [...events.values()]
          .sort((a, b) => a.occurredAt - b.occurredAt)
          .map(payload => ({ payload, idempotencyKey: testEventId(payload) })),
        updatedState: { from: until }
      };
    }
  })
  .routingMatchers(routingMatchers)
  .build();

export const testTriggers = (
  [
    ['test_completed', 'Test Completed', 'test.completed'],
    ['test_failed', 'Test Failed', 'test.failed']
  ] as const
).map(([key, name, type]) =>
  SlateTrigger.create(spec, {
    key,
    name,
    description: `Receives the GTmetrix ${name.toLowerCase()} event.`
  })
    .triggerGroup(testEvents)
    .input(testEventSchema)
    .output(testOutput)
    .eventAttributes(['testId', 'state', 'source', 'pageId', 'reportId'])
    .matches(payload => {
      const result = testEventSchema.safeParse(payload);
      return result.success && result.data.kind === key;
    })
    .map(async ({ input }) => ({
      id: testEventId(input),
      type,
      output: {
        testId: input.test.id,
        state: input.test.attributes.state,
        source: input.test.attributes.source,
        pageId: input.test.attributes.page,
        reportId: input.test.attributes.report,
        url: input.test.attributes.url,
        occurredAt: input.occurredAt,
        error: input.test.attributes.error,
        test: input.test
      }
    }))
    .build()
);

const pageSelection = z.object({
  pageId: pageId.describe(
    'Select the monitored page to watch. Page IDs are available from List Pages.'
  )
});
const alertCheckpoint = checkpoint.extend(pageSelection.shape);
const alertEventSchema = z.object({ pageId, alert: alertRow });
const alertEventId = (event: z.infer<typeof alertEventSchema>) =>
  `performance_alert:${event.pageId}:${event.alert.id}`;

export const performanceAlertEvents = triggerGroup(spec, {
  key: 'performance_alert_events',
  name: 'Performance Alert Events',
  description:
    'Receive metric threshold or report failure alerts for one monitored GTmetrix page.',
  eventSchema: alertEventSchema,
  selectionSchema: pageSelection
})
  .selectionOptions({
    pageId: {
      list: async ctx => {
        const pageNumber =
          ctx.input.pageToken == null
            ? 1
            : parseWithServiceError(
                pageIndex,
                ctx.input.pageToken,
                'Invalid GTmetrix pages cursor.'
              );
        const result = await clientFor(ctx.auth).listPages({
          pageNumber,
          pageSize: 100,
          filterUrl: ctx.input.query?.trim() || undefined
        });
        if (result.currentPage !== pageNumber)
          throw createApiServiceError('GTmetrix returned an unexpected page list page.');
        return {
          options: result.items
            .filter(page => pageId.safeParse(page.pageId).success)
            .map(page => ({ value: page.pageId, label: `${page.url} (${page.pageId})` })),
          nextPageToken: result.nextPage ? pageNumber + 1 : null
        };
      }
    }
  })
  .polling({
    intervalSeconds,
    pollEvents: async ctx => {
      const { pageId } = parseWithServiceError(
        pageSelection,
        ctx.input.selection,
        'Select a monitored GTmetrix page.'
      );
      const now = epoch();
      const client = clientFor(ctx.auth);
      if (ctx.input.state == null) {
        // Validate access before advancing the initial baseline.
        await client.listPerformanceAlertEvents(pageId, 1);
        return { events: [], updatedState: { pageId, from: now } };
      }
      const { from, pageId: savedPageId } = parseWithServiceError(
        alertCheckpoint,
        ctx.input.state,
        'Invalid saved GTmetrix alert checkpoint.'
      );
      if (savedPageId !== pageId)
        throw createApiServiceError(
          'The saved GTmetrix alert checkpoint belongs to a different page.'
        );
      // Alert history is newest first and does not have timestamp filters.
      const until = now - visibilityDelay;
      if (until <= from) return { events: [] };
      const events = new Map<string, z.infer<typeof alertEventSchema>>();
      let previousTimestamp = Number.POSITIVE_INFINITY;
      for (let page = 1; page <= maxPages; page++) {
        const batch = await client.listPerformanceAlertEvents(pageId, page);
        if (batch.meta.curr_page !== page)
          throw createApiServiceError('GTmetrix returned an unexpected alert page.');
        for (const alert of batch.data) {
          const occurredAt = alert.attributes.timestamp;
          if (occurredAt > previousTimestamp)
            throw createApiServiceError('GTmetrix alert history was not newest first.');
          previousTimestamp = occurredAt;
          if (occurredAt <= from || occurredAt > until) continue;
          const event = { pageId, alert };
          events.set(alertEventId(event), event);
        }
        if (previousTimestamp <= from || !batch.links?.next) break;
        if (page === maxPages)
          throw createApiServiceError('GTmetrix performance alert polling exceeded 10 pages.');
      }
      return {
        events: [...events.values()]
          .reverse()
          .map(payload => ({ payload, idempotencyKey: alertEventId(payload) })),
        updatedState: { pageId, from: until }
      };
    }
  })
  .routingMatchers(routingMatchers)
  .build();

export const performanceAlertTriggered = SlateTrigger.create(spec, {
  key: 'performance_alert_triggered',
  name: 'Performance Alert Triggered',
  description:
    'Receives a configured performance alert or report generation error for a monitored page.'
})
  .triggerGroup(performanceAlertEvents)
  .input(alertEventSchema)
  .output(
    z.object({
      alertId: z.string(),
      pageId,
      reportId: z.string().nullish(),
      triggeredAt: timestamp,
      alerts: alertRow.shape.attributes.shape.alerts
    })
  )
  .eventAttributes(['alertId', 'pageId', 'reportId'])
  .matches(payload => alertEventSchema.safeParse(payload).success)
  .map(async ({ input }) => ({
    id: alertEventId(input),
    type: 'performance_alert.triggered',
    output: {
      alertId: input.alert.id,
      pageId: input.pageId,
      reportId: input.alert.attributes.report_id,
      triggeredAt: input.alert.attributes.timestamp,
      alerts: input.alert.attributes.alerts
    }
  }))
  .build();
