import { createHash } from 'node:crypto';
import {
  assertNewPageToken,
  createApiServiceError,
  getUpstreamErrorStatus,
  parseWithServiceError,
  SlateTrigger,
  seenEntrySchema,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const PAGE_SIZE = 100;
const PAGE_BUDGET = 10;
const OVERLAP_SECONDS = 3600;
const BATCH_LIFETIME_SECONDS = 48 * 3600;
const seconds = z.number().int().nonnegative();
const identity = z.string().min(1).max(128);
const terminal = z.enum(['completed', 'failed', 'cancelled', 'expired']);
const batchSchema = z.object({
  id: identity,
  object: z.literal('batch'),
  status: z.string(),
  created_at: seconds,
  completed_at: seconds.nullish(),
  failed_at: seconds.nullish(),
  cancelled_at: seconds.nullish(),
  expired_at: seconds.nullish(),
  model: z.string().nullish(),
  output_file_id: identity.nullish(),
  error_file_id: identity.nullish()
});
const batchPage = z.object({
  object: z.literal('list'),
  data: z.array(batchSchema).max(PAGE_SIZE),
  has_more: z.boolean(),
  last_id: identity.nullable()
});
const batchEvent = z.object({
  batchId: identity,
  status: terminal,
  finishedAt: seconds,
  model: z.string().nullish(),
  outputFileId: identity.nullish(),
  errorFileId: identity.nullish()
});
const logTypes = {
  video: z.enum(['video.completed', 'video.failed', 'video.cancelled']),
  image: z.enum(['image.completed', 'image.failed', 'image.cancelled']),
  audio: z.enum(['audio.completed', 'audio.failed', 'audio.cancelled']),
  transcription: z.enum([
    'transcription.completed',
    'transcription.failed',
    'transcription.cancelled'
  ]),
  response: z.enum([
    'response.completed',
    'response.incomplete',
    'response.failed',
    'response.cancelled'
  ])
};
const logId = z.string().regex(/^evt_[A-Za-z0-9_-]{22}$/);
const logSchema = z.object({
  id: logId,
  object: z.literal('webhook_event'),
  type: z.string(),
  task_id: identity,
  created_at: seconds
});
const logPage = z.object({
  object: z.literal('list'),
  data: z.array(logSchema).max(PAGE_SIZE),
  has_more: z.boolean()
});
const logEvent = z.object({
  eventId: logId,
  taskId: identity,
  eventType: z.string(),
  finishedAt: seconds
});
const cursorSchema = z.object({ after: identity, lastTime: seconds });
type Cursor = z.infer<typeof cursorSchema>;
const stateSchema = z.object({
  scope: z.string(),
  startAt: seconds,
  checkedAt: seconds,
  seen: z.array(seenEntrySchema),
  scan: z.object({ until: seconds, cursor: cursorSchema.nullable() }).nullish()
});
type AuthContext = { auth: { token: string }; config: { baseUrl: string } };
const scopeFor = (ctx: AuthContext) =>
  createHash('sha256')
    .update(JSON.stringify([ctx.config.baseUrl.replace(/\/+$/, ''), ctx.auth.token]))
    .digest('hex');
const clientFor = (ctx: AuthContext) =>
  new Client({ token: ctx.auth.token, baseUrl: ctx.config.baseUrl });
const matchers = async (ctx: AuthContext) => [{ accountKey: scopeFor(ctx) }];
const batchId = (row: z.infer<typeof batchEvent>) => `${row.batchId}:${row.status}`;
const logEventTypes = new Set<string>(
  Object.values(logTypes).flatMap(types => [...types.options])
);

async function pollWindow<T extends { finishedAt: number }>(
  scope: string,
  savedState: unknown,
  read: (cutoff: number, cursor?: Cursor) => AsyncGenerator<T, Cursor | null, void>,
  eventId: (event: T) => string,
  warn: (warning: { reason: string; message: string }) => void
) {
  let now = Math.floor(Date.now() / 1000);
  let state =
    savedState == null
      ? null
      : parseWithServiceError(stateSchema, savedState, 'Invalid AI/ML API event checkpoint.');
  if (!state || state.scope !== scope) {
    return { events: [], updatedState: { scope, startAt: now, checkedAt: now, seen: [] } };
  }
  let cutoff = Math.max(state.startAt, state.checkedAt - OVERLAP_SECONDS);
  let until = state.scan?.until ?? now;
  if (until <= state.checkedAt) return { events: [] };
  let seen = new Map(state.seen.map(entry => [entry.key, entry]));
  let events: { payload: T; idempotencyKey: string }[] = [];
  let resumed = state.scan?.cursor ?? undefined;
  let scan = read(cutoff, resumed);
  let result: Awaited<ReturnType<typeof scan.next>>;
  try {
    result = await scan.next();
  } catch (error) {
    if (!resumed || getUpstreamErrorStatus(error) !== 400) throw error;
    warn({
      reason: 'aiml_poll_cursor_rejected',
      message: 'AI/ML API rejected a saved event cursor; the same scan will restart.'
    });
    return { events: [], updatedState: { ...state, scan: { until, cursor: null } } };
  }
  for (; !result.done; result = await scan.next()) {
    let payload = result.value;
    if (payload.finishedAt < cutoff || payload.finishedAt >= until) continue;
    let key = eventId(payload);
    if (!seen.has(key)) events.push({ payload, idempotencyKey: key });
    seen.set(key, { key, at: payload.finishedAt });
  }
  let cursor = result.value;
  return {
    events: events.sort((a, b) => a.payload.finishedAt - b.payload.finishedAt),
    updatedState: {
      ...state,
      checkedAt: cursor ? state.checkedAt : until,
      seen: [...seen.values()].filter(entry => cursor || entry.at >= until - OVERLAP_SECONDS),
      scan: cursor ? { until, cursor } : null
    }
  };
}

async function* readBatches(
  client: Client,
  cutoff: number,
  cursor?: Cursor
): AsyncGenerator<z.infer<typeof batchEvent>, Cursor | null, void> {
  let after = cursor?.after;
  let cursors = new Set(after ? [after] : []);
  let ids = new Set(cursors);
  let lastTime = cursor?.lastTime ?? Number.POSITIVE_INFINITY;
  for (let i = 0; i < PAGE_BUDGET; i++) {
    let page = parseWithServiceError(
      batchPage,
      await client.listFileBatches({ limit: PAGE_SIZE, after }),
      'AI/ML API returned an invalid batch list.'
    );
    for (let batch of page.data) {
      if (batch.created_at > lastTime || ids.has(batch.id)) {
        throw createApiServiceError(
          'AI/ML API returned out-of-order or overlapping batch pages.'
        );
      }
      lastTime = batch.created_at;
      ids.add(batch.id);
      if (batch.created_at < cutoff - BATCH_LIFETIME_SECONDS) return null;
      let status = terminal.safeParse(batch.status);
      if (!status.success) continue;
      let finishedAt = batch[`${status.data}_at`];
      if (finishedAt == null) continue;
      yield {
        batchId: batch.id,
        status: status.data,
        finishedAt,
        model: batch.model,
        outputFileId: batch.output_file_id,
        errorFileId: batch.error_file_id
      };
    }
    if (!page.has_more) return null;
    if (!page.last_id || page.last_id !== page.data.at(-1)?.id) {
      throw createApiServiceError('AI/ML API omitted the batch cursor.');
    }
    assertNewPageToken(cursors, page.last_id, () =>
      createApiServiceError('AI/ML API repeated a batch cursor.')
    );
    after = page.last_id;
  }
  return after ? { after, lastTime } : null;
}

async function* readLog(
  client: Client,
  cutoff: number,
  cursor?: Cursor
): AsyncGenerator<z.infer<typeof logEvent>, Cursor | null, void> {
  let after = cursor?.after;
  let cursors = new Set(after ? [after] : []);
  let ids = new Set(cursors);
  let lastTime = cursor?.lastTime ?? Number.POSITIVE_INFINITY;
  for (let i = 0; i < PAGE_BUDGET; i++) {
    let page = parseWithServiceError(
      logPage,
      await client.listWebhookEvents({ limit: PAGE_SIZE, after }),
      'AI/ML API returned an invalid webhook event list.'
    );
    for (let row of page.data) {
      if (row.created_at > lastTime || ids.has(row.id)) {
        throw createApiServiceError(
          'AI/ML API returned out-of-order or overlapping webhook event pages.'
        );
      }
      lastTime = row.created_at;
      ids.add(row.id);
      if (row.created_at < cutoff) return null;
      if (!logEventTypes.has(row.type)) continue;
      yield {
        eventId: row.id,
        taskId: row.task_id,
        eventType: row.type,
        finishedAt: row.created_at
      };
    }
    if (!page.has_more) return null;
    let next = page.data.at(-1)?.id;
    if (!next) throw createApiServiceError('AI/ML API omitted the webhook event cursor.');
    assertNewPageToken(cursors, next, () =>
      createApiServiceError('AI/ML API repeated a webhook event cursor.')
    );
    after = next;
  }
  return after ? { after, lastTime } : null;
}

export let batchEvents = triggerGroup(spec, {
  key: 'batch_events',
  name: 'File Batch Events',
  description: 'Watch terminal outcomes of AI/ML API file-based batches.',
  eventSchema: batchEvent
})
  .routingMatchers(matchers)
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx =>
      pollWindow(
        scopeFor(ctx),
        ctx.input.state,
        (cutoff, cursor) => readBatches(clientFor(ctx), cutoff, cursor),
        batchId,
        warning => ctx.warn(warning)
      )
  })
  .build();

export let asyncEvents = triggerGroup(spec, {
  key: 'async_job_events',
  name: 'Async Job Events',
  description: 'Watch async job outcomes recorded in the AI/ML API webhook event log.',
  eventSchema: logEvent
})
  .routingMatchers(matchers)
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx =>
      pollWindow(
        scopeFor(ctx),
        ctx.input.state,
        (cutoff, cursor) => readLog(clientFor(ctx), cutoff, cursor),
        event => event.eventId,
        warning => ctx.warn(warning)
      )
  })
  .build();

export let batchFinished = SlateTrigger.create(spec, {
  key: 'batch_finished',
  name: 'File Batch Finished'
})
  .triggerGroup(batchEvents)
  .input(batchEvent)
  .output(batchEvent)
  .eventAttributes(['batchId', 'status', 'model'])
  .matches(payload => batchEvent.safeParse(payload).success)
  .map(async ctx => ({
    type: `batch.${ctx.input.status}`,
    id: batchId(ctx.input),
    output: ctx.input
  }))
  .build();

const logTrigger = (family: keyof typeof logTypes, name: string) => {
  let schema = logEvent.extend({ eventType: logTypes[family] });
  return SlateTrigger.create(spec, {
    key: `${family}_finished`,
    name,
    description:
      'Triggers when the job reaches a terminal state in the AI/ML API webhook event log.'
  })
    .triggerGroup(asyncEvents)
    .input(schema)
    .output(schema)
    .eventAttributes(['taskId', 'eventType'])
    .matches(payload => schema.safeParse(payload).success)
    .map(async ctx => ({
      type: ctx.input.eventType,
      id: ctx.input.eventId,
      output: ctx.input
    }))
    .build();
};

export let videoFinished = logTrigger('video', 'Video Generation Finished');
export let imageFinished = logTrigger('image', 'Image Generation Finished');
export let audioFinished = logTrigger('audio', 'Audio Generation Finished');
export let transcriptionFinished = logTrigger('transcription', 'Transcription Finished');
export let responseFinished = logTrigger('response', 'Background Response Finished');
