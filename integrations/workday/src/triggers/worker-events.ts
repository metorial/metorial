import { createHash } from 'node:crypto';
import { parseWithServiceError, SlateTrigger, seenEntryKey, triggerGroup } from 'slates';
import { z } from 'zod';
import { createClient } from '../lib/client';
import { reject } from '../lib/contracts';
import { spec } from '../spec';

const pageSize = 100;
// Bounds the saved state; larger tenants watch a stable sample picked by hashed ID.
const maxWorkers = 20_000;
// Pages overlap so that workers shifting during the scan are not skipped.
const pageStep = 90;
// About 670 requests, which fits the package's poll timeout.
const maxScanned = 60_000;
const workerSchema = z.object({
  id: z.string().min(1),
  descriptor: z.string().min(1),
  businessTitle: z.string().optional(),
  isManager: z.boolean().optional(),
  primarySupervisoryOrganization: z.object({ id: z.string().min(1) }).optional()
});
const output = z.object({
  workerId: z.string(),
  displayName: z.string(),
  businessTitle: z.string().optional(),
  isManager: z.boolean().optional(),
  supervisoryOrganizationId: z.string().optional()
});
const eventSchema = output.extend({
  kind: z.enum(['visible', 'summary_changed']),
  id: z.string()
});
const checkpoint = z.object({
  version: z.literal(2),
  baseUrl: z.string(),
  tenant: z.string(),
  revision: z.number().int().nonnegative(),
  // Each entry is a hashed worker ID followed by a hashed summary.
  workers: z.array(z.string().length(32)).max(maxWorkers),
  ceiling: z.string().length(16).nullable()
});
const identity = (client: ReturnType<typeof createClient>) => ({
  baseUrl: client.baseUrl,
  tenant: client.tenant
});

export const workerEvents = triggerGroup(spec, {
  key: 'worker_events',
  name: 'Worker Events',
  description:
    'Detects workers becoming visible and changes to worker summaries visible to the connected account.',
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const client = createClient(ctx.auth, ctx.config);
      const binding = identity(client);
      const saved =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              checkpoint,
              ctx.input.state,
              'The saved Workday worker checkpoint is invalid.'
            );
      if (saved && (saved.baseUrl !== binding.baseUrl || saved.tenant !== binding.tenant))
        return reject('The saved Workday worker checkpoint belongs to a different tenant.');
      const before = new Map(
        saved?.workers.map(entry => [entry.slice(0, 16), entry.slice(16)])
      );
      if (saved && before.size !== saved.workers.length)
        return reject('The saved Workday worker checkpoint contains duplicate worker IDs.');
      const revision = (saved?.revision ?? 0) + 1;
      const workers = new Map<string, string>();
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      for (let offset = 0; ; offset += pageStep) {
        const page = await client.listWorkers({ offset, limit: pageSize });
        if (!page.data.length && offset < page.total)
          return reject(
            'Workday returned an empty worker page. The snapshot will be retried.'
          );
        for (const raw of page.data) {
          const worker = parseWithServiceError(
            workerSchema,
            raw,
            'Workday returned an invalid worker summary.'
          );
          if (workers.has(worker.id)) continue;
          const summary = {
            workerId: worker.id,
            displayName: worker.descriptor,
            businessTitle: worker.businessTitle,
            isManager: worker.isManager,
            supervisoryOrganizationId: worker.primarySupervisoryOrganization?.id
          };
          const hash = seenEntryKey(worker.id);
          const digest = seenEntryKey(JSON.stringify(summary));
          workers.set(worker.id, hash + digest);
          const previous = before.get(hash);
          if (!saved || previous === digest) continue;
          // Outside the watched sample, an unknown worker is not evidence of a new one.
          if (previous === undefined && saved.ceiling !== null && hash >= saved.ceiling)
            continue;
          const kind = previous === undefined ? 'visible' : 'summary_changed';
          const id = JSON.stringify([
            binding.baseUrl,
            binding.tenant,
            revision,
            kind,
            worker.id,
            digest
          ]);
          events.push({ payload: { ...summary, id, kind }, idempotencyKey: id });
        }
        if (offset + pageSize >= page.total) break;
        if (offset + pageSize >= maxScanned) {
          ctx.warn({
            message: 'Workday tenant is too large to scan in one poll; it was cut short.',
            visibleWorkers: page.total,
            scanned: workers.size
          });
          break;
        }
      }
      let watched = [...workers.values()];
      let ceiling: string | null = null;
      if (watched.length > maxWorkers) {
        watched.sort();
        ceiling = watched[maxWorkers]?.slice(0, 16) ?? null;
        watched = watched.slice(0, maxWorkers);
        ctx.warn({
          message:
            'Workday tenant is very large; only a stable sample of 20,000 workers is watched.',
          visibleWorkers: workers.size
        });
      }
      return {
        events,
        updatedState: { version: 2, ...binding, revision, workers: watched, ceiling }
      };
    }
  })
  .routingMatchers(async ctx => [identity(createClient(ctx.auth, ctx.config))])
  .build();

export const workerTriggers = (
  [
    ['visible', 'worker_became_visible', 'Worker Became Visible'],
    ['summary_changed', 'worker_summary_changed', 'Worker Summary Changed']
  ] as const
).map(([kind, key, name]) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(workerEvents)
    .input(eventSchema)
    .output(output)
    .eventAttributes(['workerId', 'supervisoryOrganizationId', 'isManager'])
    .matches(payload => {
      const event = eventSchema.safeParse(payload);
      return event.success && event.data.kind === kind;
    })
    .map(async ({ input: { id, kind, ...summary } }) => ({
      id,
      type: `worker.${kind}`,
      output: summary
    }))
    .build()
);
