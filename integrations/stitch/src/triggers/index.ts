import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { accountId, resolveRegion, StitchConnectClient } from '../lib/client';
import { spec } from '../spec';

const id = z.number().int().positive();
const timestamp = z.iso.datetime({ offset: true });
const regionSchema = z.enum(['us', 'eu']);
const account = z.object({ accountId: id, region: regionSchema });
const exitCode = z.number().int().nullable();
const extraction = account.extend({
  sourceId: id,
  sourceType: z.string().optional(),
  jobName: z.string().min(1),
  startedAt: timestamp,
  completedAt: timestamp,
  status: z.enum(['succeeded', 'failed', 'unknown']),
  discoveryExitCode: exitCode,
  tapExitCode: exitCode,
  targetExitCode: exitCode
});
const load = account.extend({
  sourceName: z.string().min(1),
  streamName: z.string().min(1),
  loadedAt: timestamp
});
const extractionEvent = extraction.extend({ kind: z.literal('extraction') });
const loadEvent = load.extend({ kind: z.literal('load') });
const eventSchema = z.discriminatedUnion('kind', [extractionEvent, loadEvent]);
type Event = z.infer<typeof eventSchema>;
type Account = z.infer<typeof account>;
const extractionRow = z.object({
  stitch_client_id: id,
  source_id: id,
  job_name: extraction.shape.jobName,
  start_time: timestamp,
  completion_time: timestamp,
  source_type: z.string().optional(),
  tap_name: z.string().optional(),
  discovery_exit_status: exitCode,
  tap_exit_status: exitCode,
  target_exit_status: exitCode
});
const loadRow = z.object({
  stitch_client_id: id,
  source_name: load.shape.sourceName,
  stream_name: load.shape.streamName,
  last_batch_loaded_at: timestamp.nullable()
});
const state = account.extend({
  activatedAt: z.number().int().nonnegative(),
  nextExtractionPage: id.default(1),
  nextLoadPage: id.default(1),
  latest: z.record(z.string(), z.object({ id: z.string(), at: z.number() }))
});
const pagesPerFeed = 10;
const retentionMs = 61 * 24 * 60 * 60 * 1000;
const key = (event: Event) =>
  JSON.stringify(
    event.kind === 'extraction'
      ? [event.kind, event.sourceId]
      : [event.kind, event.sourceName, event.streamName]
  );
const observedAt = (event: Event) =>
  event.kind === 'extraction' ? event.completedAt : event.loadedAt;
const value = (event: Event) =>
  event.kind === 'extraction' ? event.jobName : new Date(event.loadedAt).toISOString();
const eventId = (event: Event) =>
  JSON.stringify([event.region, event.accountId, key(event), value(event)]);
const getAccount = (
  auth: { token: string; clientId?: string; region?: 'us' | 'eu' },
  config: { clientId?: string; region?: string }
) => {
  if (auth.token.startsWith('at_'))
    throw createApiServiceError('Stitch replication events require a Connect account token.');
  return {
    accountId: Number(accountId(auth.clientId ?? config.clientId)),
    region: resolveRegion(auth.region, config)
  };
};

type Scan = {
  observed: Event[];
  nextPage: number;
  pagesRead: number;
  failure?: { error: unknown };
};
const scanPages = async (
  kind: 'extractions' | 'loads',
  id: number,
  nextPage: number,
  read: StitchConnectClient['listExtractions'],
  decode: (row: Record<string, unknown>) => Event | null
): Promise<Scan> => {
  const observed: Event[] = [];
  for (let pagesRead = 0; pagesRead < pagesPerFeed; pagesRead++) {
    try {
      const response = await read(nextPage);
      if (response.page !== nextPage)
        throw createApiServiceError('Stitch returned a different page than requested.');
      if (
        response.links?.next &&
        response.links.next !== `/v4/${id}/${kind}?page=${nextPage + 1}`
      )
        throw createApiServiceError('Stitch returned an invalid job continuation.');
      // Parse the entire page before accepting any rows or advancing the cursor.
      const page = response.data.map(decode).filter((value): value is Event => value !== null);
      observed.push(...page);
      if (!response.links?.next) return { observed, nextPage: 1, pagesRead: pagesRead + 1 };
      nextPage++;
    } catch (error) {
      return { observed, nextPage, pagesRead, failure: { error } };
    }
  }
  return { observed, nextPage, pagesRead: pagesPerFeed };
};
const assertAccount = (actual: number, expected: number) => {
  if (actual !== expected)
    throw createApiServiceError('Stitch returned a record for a different account.');
};
const decodeExtraction = (identity: Account, raw: unknown): Event => {
  const row = parseWithServiceError(extractionRow, raw, 'Invalid Stitch extraction record.');
  assertAccount(row.stitch_client_id, identity.accountId);
  const codes = [row.discovery_exit_status, row.tap_exit_status, row.target_exit_status];
  return {
    ...identity,
    kind: 'extraction',
    sourceId: row.source_id,
    sourceType: row.source_type ?? row.tap_name,
    jobName: row.job_name,
    startedAt: row.start_time,
    completedAt: row.completion_time,
    status: codes.some(code => code !== null && code !== 0)
      ? 'failed'
      : codes.every(code => code === 0)
        ? 'succeeded'
        : 'unknown',
    discoveryExitCode: row.discovery_exit_status,
    tapExitCode: row.tap_exit_status,
    targetExitCode: row.target_exit_status
  };
};
const decodeLoad = (identity: Account, raw: unknown): Event | null => {
  const row = parseWithServiceError(loadRow, raw, 'Invalid Stitch load record.');
  assertAccount(row.stitch_client_id, identity.accountId);
  if (!row.last_batch_loaded_at) return null;
  return {
    ...identity,
    kind: 'load',
    sourceName: row.source_name,
    streamName: row.stream_name,
    loadedAt: row.last_batch_loaded_at
  };
};

export const replicationEvents = triggerGroup(spec, {
  key: 'replication_events',
  name: 'Replication Events',
  description: 'Watch the latest Stitch extractions and successful stream loads.',
  eventSchema
})
  .routingMatchers(async ({ auth, config }) => [getAccount(auth, config)])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const { auth, config, input } = ctx;
      const identity = getAccount(auth, config);
      const saved =
        input.state == null
          ? null
          : parseWithServiceError(
              state,
              input.state,
              'Invalid saved Stitch replication state.'
            );
      const previous =
        saved?.accountId === identity.accountId && saved.region === identity.region
          ? saved
          : null;
      const now = Date.now();
      const activatedAt = previous?.activatedAt ?? now;
      const client = new StitchConnectClient({
        token: auth.token,
        clientId: String(identity.accountId),
        region: identity.region
      });
      // These endpoints return the latest record per resource, not a chronological feed.
      const [extractions, loads] = await Promise.all([
        // https://www.stitchdata.com/docs/developers/stitch-connect/api#list-last-extractions
        scanPages(
          'extractions',
          identity.accountId,
          previous?.nextExtractionPage ?? 1,
          page => client.listExtractions(page),
          row => decodeExtraction(identity, row)
        ),
        // https://www.stitchdata.com/docs/developers/stitch-connect/api#list-last-loads-for-account
        scanPages(
          'loads',
          identity.accountId,
          previous?.nextLoadPage ?? 1,
          page => client.listLoads(page),
          row => decodeLoad(identity, row)
        )
      ]);
      if (extractions.failure && loads.failure && !extractions.pagesRead && !loads.pagesRead)
        throw extractions.failure.error;
      if (extractions.failure) ctx.warn({ message: 'stitch_extraction_poll_page_failed' });
      if (loads.failure) ctx.warn({ message: 'stitch_load_poll_page_failed' });

      const mayPrune = !extractions.failure && !loads.failure;
      const latest = new Map(
        Object.entries(previous?.latest ?? {}).filter(
          ([, value]) => !mayPrune || value.at >= now - retentionMs
        )
      );
      const events: { payload: Event; idempotencyKey: string }[] = [];
      const seen = new Set<string>();
      for (const payload of [...extractions.observed, ...loads.observed].sort(
        (a, b) => Date.parse(observedAt(a)) - Date.parse(observedAt(b))
      )) {
        const idempotencyKey = eventId(payload);
        if (seen.has(idempotencyKey)) continue;
        seen.add(idempotencyKey);
        const resource = key(payload);
        const at = Date.parse(observedAt(payload));
        const id = value(payload);
        const last = latest.get(resource);
        if (last && (last.at > at || last.id === id)) continue;
        latest.set(resource, { id, at });
        if (at >= activatedAt) events.push({ payload, idempotencyKey });
      }
      return {
        events,
        updatedState: {
          ...identity,
          activatedAt,
          nextExtractionPage: extractions.nextPage,
          nextLoadPage: loads.nextPage,
          latest: Object.fromEntries(latest)
        }
      };
    }
  })
  .build();

export const extractionFinished = SlateTrigger.create(spec, {
  key: 'extraction_finished',
  name: 'Extraction Finished',
  description: 'Stitch reports a new latest completed extraction for a source.'
})
  .triggerGroup(replicationEvents)
  .input(extractionEvent)
  .output(extraction)
  .eventAttributes(['sourceId', 'jobName', 'status'])
  .matches(payload => extractionEvent.safeParse(payload).success)
  .map(async ({ input }) => {
    const { kind: _kind, ...output } = input;
    return { type: 'extraction.finished', id: eventId(input), output };
  })
  .build();

export const streamLoaded = SlateTrigger.create(spec, {
  key: 'stream_loaded',
  name: 'Stream Loaded',
  description: 'Stitch reports a new latest successful load for a destination table.'
})
  .triggerGroup(replicationEvents)
  .input(loadEvent)
  .output(load)
  .eventAttributes(['sourceName', 'streamName'])
  .matches(payload => loadEvent.safeParse(payload).success)
  .map(async ({ input }) => {
    const { kind: _kind, ...output } = input;
    return { type: 'stream.loaded', id: eventId(input), output };
  })
  .build();
