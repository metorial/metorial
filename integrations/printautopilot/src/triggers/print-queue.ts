import { createHash } from 'node:crypto';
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

const numericId = z.number().int().positive();
const queue = z.object({
  Printer: z.object({ id: numericId, name: z.string() }),
  PaperSize: z.object({ id: numericId, name: z.string() }),
  scaling: z.number(),
  documents: z
    .array(z.object({ id: numericId, file_name: z.string(), printable_queue_id: numericId }))
    .max(5)
});
const eventSchema = z.object({
  documentId: numericId,
  queueId: numericId,
  fileName: z.string(),
  printerId: numericId,
  printerName: z.string(),
  paperSize: z.string(),
  scaling: z.number()
});
const maxEntries = 5000;
const retentionMs = 7 * 24 * 60 * 60 * 1000;
const stateSchema = z.object({ seen: z.array(seenEntrySchema).max(maxEntries) });
const eventId = (document: z.infer<typeof eventSchema>) =>
  `${document.queueId}:${document.documentId}`;

// https://printautopilot.com/docs/api#tag/Desktop-client/operation/getPrintJobs
// https://printautopilot.com/docs/openapi.yaml
export const printQueue = triggerGroup(spec, {
  key: 'print_queue',
  name: 'Print Queue',
  description: 'Report newly observed documents waiting in a print queue.',
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const state = stateSchema.nullable().safeParse(ctx.input.state);
      if (!state.success)
        throw createApiServiceError('Invalid PrintAutopilot queue checkpoint.');
      const client = new Client(ctx.auth.token);
      const poll = z
        .array(queue)
        .safeParse(await client.getPrintJobs({ omitResponseBodyFromTrace: true }));
      if (!poll.success)
        throw createApiServiceError('PrintAutopilot returned an invalid queue snapshot.');

      const now = Date.now();
      const cutoff = now - retentionMs;
      const previous = state.data?.seen ?? [];
      const seen = new Set(previous.map(entry => entry.key));
      const visible = new Map<string, z.infer<typeof seenEntrySchema>>();
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      for (const job of poll.data) {
        for (const document of job.documents) {
          const payload = {
            documentId: document.id,
            queueId: document.printable_queue_id,
            fileName: document.file_name,
            printerId: job.Printer.id,
            printerName: job.Printer.name,
            paperSize: job.PaperSize.name,
            scaling: job.scaling
          };
          const idempotencyKey = eventId(payload);
          const key = seenEntryKey(idempotencyKey);
          if (state.data && !seen.has(key) && !visible.has(key))
            events.push({ payload, idempotencyKey });
          visible.set(key, { key, at: now });
        }
      }

      // Zero credits can hide every waiting job. Keep the saved snapshot until jobs
      // are visible again, then refresh visible IDs before expiring absent ones.
      if (visible.size === 0)
        return state.data ? { events } : { events, updatedState: { seen: [] } };

      let overflow = false;
      const onOverflow = () => {
        overflow = true;
      };
      const current = pruneSeenEntries(visible.values(), { cutoff, maxEntries, onOverflow });
      const history = pruneSeenEntries(
        previous.filter(entry => !visible.has(entry.key)),
        { cutoff, maxEntries: maxEntries - current.length, onOverflow }
      );
      if (overflow) ctx.warn('printautopilot_queue_checkpoint_full');
      return { events, updatedState: { seen: [...current, ...history] } };
    }
  })
  .routingMatchers(async ctx => [
    { credential: createHash('sha256').update(ctx.auth.token).digest('hex') }
  ])
  .build();

export const documentQueued = SlateTrigger.create(spec, {
  key: 'document_queued',
  name: 'Document Observed in Print Queue'
})
  .triggerGroup(printQueue)
  .input(eventSchema)
  .output(eventSchema)
  .eventAttributes(['documentId', 'queueId', 'printerId'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input }) => ({ type: 'document.queued', id: eventId(input), output: input }))
  .build();
