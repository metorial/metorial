import { parseWithServiceError, SlateTrigger, seenEntryKey, triggerGroup } from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const overlap = 24 * 60 * 60_000;
const recordLimit = 10_000;
const finished = ['success', 'warning', 'failed', 'stopped'];

const runSchema = z.object({
  runId: z.string(),
  agentId: z.string(),
  agentName: z.string().optional(),
  status: z.string(),
  mode: z.string().optional(),
  source: z.string().optional(),
  startedAt: z.string().optional(),
  endedAt: z.string().optional(),
  statusUrl: z.string().optional()
});
const runRowSchema = z.object({
  id: z.string().min(1),
  agentId: z.string(),
  agentName: z.string().nullish(),
  status: z.string(),
  mode: z.string().nullish(),
  source: z.string().nullish(),
  startedAt: z.string().nullish(),
  endedAt: z.string().nullish(),
  statusUrl: z.string().nullish()
});
const runStateSchema = z.object({ account: z.string(), seen: z.array(z.string()).max(200) });

const documentSchema = z.object({
  recordId: z.string(),
  documentId: z.string(),
  extractorId: z.string(),
  folderId: z.string(),
  fileName: z.string(),
  uploadedAt: z.string(),
  pageNumber: z.number().optional(),
  data: z.unknown()
});
const documentStateSchema = z.object({
  account: z.string(),
  since: z.number(),
  seen: z.array(z.tuple([z.string(), z.number()]))
});

let account = (auth: { token: string; email?: string }) =>
  seenEntryKey(`${auth.email ?? ''}:${auth.token}`);

export let agentRuns = triggerGroup(spec, {
  key: 'agent_runs',
  name: 'Agent Runs',
  eventSchema: runSchema
})
  .routingMatchers(async ctx => [{ account: account(ctx.auth) }])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      let id = account(ctx.auth);
      let saved =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              runStateSchema,
              ctx.input.state,
              'The saved AlgoDocs run checkpoint is invalid.'
            );
      let state = saved?.account === id ? saved : null;
      let rows = parseWithServiceError(
        z.array(z.unknown()),
        await new Client(ctx.auth).listRuns(200),
        'AlgoDocs returned an invalid run list.'
      );
      // One unusable run must not block the others.
      let done = rows.flatMap(raw => {
        let row = runRowSchema.safeParse(raw).data;
        if (!row) ctx.warn('An unreadable AlgoDocs run was skipped.');
        return row && finished.includes(row.status) ? [row] : [];
      });
      let previous = new Set(state?.seen);
      if (rows.length === 200 && previous.size && !done.some(row => previous.has(row.id)))
        ctx.warn(
          'More AlgoDocs runs were created than one check can read; some were skipped.'
        );
      let events = state
        ? done
            .filter(row => !previous.has(row.id))
            .reverse()
            .map(row => ({
              idempotencyKey: `${id}:run:${row.id}`,
              payload: {
                runId: row.id,
                agentId: row.agentId,
                agentName: row.agentName ?? undefined,
                status: row.status,
                mode: row.mode ?? undefined,
                source: row.source ?? undefined,
                startedAt: row.startedAt ?? undefined,
                endedAt: row.endedAt ?? undefined,
                statusUrl: row.statusUrl ?? undefined
              }
            }))
        : [];
      return { events, updatedState: { account: id, seen: done.map(row => row.id) } };
    }
  })
  .build();

export let extractedDocuments = triggerGroup(spec, {
  key: 'extracted_documents',
  name: 'Extracted Documents',
  eventSchema: documentSchema
})
  .routingMatchers(async ctx => [{ account: account(ctx.auth) }])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      let id = account(ctx.auth);
      let saved =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              documentStateSchema,
              ctx.input.state,
              'The saved AlgoDocs document checkpoint is invalid.'
            );
      let state = saved?.account === id ? saved : null;
      let now = Date.now();
      let from = (state?.since ?? now) - overlap;
      let client = new Client(ctx.auth);
      let extractors = await client.getExtractors();
      let seen = new Map(state?.seen);
      let events: { idempotencyKey: string; payload: z.infer<typeof documentSchema> }[] = [];
      for (let extractor of extractors) {
        let records = await client.getExtractedDataByExtractor(extractor.id, {
          date: new Date(from).toISOString().replace(/\.\d{3}Z$/, 'Z'),
          limit: recordLimit
        });
        // Throwing here would repeat on every later check and stop all events.
        if (records.length >= recordLimit)
          ctx.warn('An AlgoDocs extractor hit the record limit; some records may be skipped.');
        for (let record of records) {
          let at = Date.parse(record.uploadedAt);
          let recordId = String(record.id);
          if (at < from || seen.has(recordId)) continue;
          seen.set(recordId, Number.isNaN(at) ? now : at);
          if (!state) continue;
          events.push({
            idempotencyKey: `${id}:document:${recordId}`,
            payload: {
              recordId,
              documentId: String(record.documentId),
              extractorId: extractor.id,
              folderId: record.folderId,
              fileName: record.fileName,
              uploadedAt: record.uploadedAt,
              pageNumber: record.pageNumber,
              data: record.data
            }
          });
        }
      }
      return {
        events,
        updatedState: {
          account: id,
          since: now,
          seen: [...seen].filter(([, at]) => at >= now - overlap)
        }
      };
    }
  })
  .build();

export let agentRunFinished = SlateTrigger.create(spec, {
  key: 'agent_run_finished',
  name: 'Agent Run Finished',
  description: 'An AI agent run finishes, succeeds with warnings, fails, or is stopped.'
})
  .triggerGroup(agentRuns)
  .input(runSchema)
  .output(runSchema)
  .matches(payload => runSchema.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: 'agent_run.finished',
    id: input.runId,
    output: input
  }))
  .build();

export let documentExtracted = SlateTrigger.create(spec, {
  key: 'document_extracted',
  name: 'Document Data Extracted',
  description: 'Extracted data becomes available for a document in any extractor.'
})
  .triggerGroup(extractedDocuments)
  .input(documentSchema)
  .output(documentSchema)
  .matches(payload => documentSchema.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: 'document.extracted',
    id: input.recordId,
    output: input
  }))
  .build();
