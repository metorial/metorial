import { createHash } from 'node:crypto';
import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const selection = z.object({
  organizationSlug: z
    .string()
    .trim()
    .min(1)
    .max(256)
    .describe('Organization slug from List Organizations.')
});
const output = selection.extend({
  code: z.string().min(1),
  message: z.string(),
  origin: z.string(),
  author: z.string(),
  createdAt: z.iso.datetime({ offset: true }),
  data: z.record(z.string(), z.unknown())
});
const eventSchema = output.extend({ eventId: z.string().min(1) });
const seenLimit = 2000;
const stateSchema = selection.extend({
  start: z.number().int().nonnegative(),
  through: z.number().int().nonnegative(),
  seen: z.array(z.tuple([z.string(), z.number().int().nonnegative()])).max(seenLimit)
});
const overlap = 60 * 60 * 1000;
const pageBudget = 20;
const pageSize = 100;
const pollError = (message: string) =>
  createApiServiceError(message, { reason: 'turso_audit_poll_invalid' });
const matcher = (token: string) => ({
  credentialId: createHash('sha256').update(token).digest('hex')
});
// Object key ordering is not part of an audit entry's identity.
const eventId = (value: unknown) =>
  createHash('sha256')
    .update(
      JSON.stringify(value, (_key, item) =>
        item && typeof item === 'object' && !Array.isArray(item)
          ? Object.fromEntries(
              Object.keys(item)
                .sort()
                .map(key => [key, item[key]])
            )
          : item
      )
    )
    .digest('hex');

// https://docs.turso.tech/api-reference/audit-logs/list
export const auditEvents = triggerGroup(spec, {
  key: 'audit_events',
  name: 'Organization Audit Events',
  description: 'Watch new entries in an organization’s Turso Platform audit log.',
  selectionSchema: selection,
  eventSchema
})
  .routingMatchers(async ({ auth }) => [matcher(auth.token)])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const { auth, input } = ctx;
      const { organizationSlug } = parseWithServiceError(
        selection,
        input.selection,
        'Select a Turso organization.'
      );
      const client = new Client({ token: auth.token, organizationSlug });
      const readPage = async (page: number, limit: number) => {
        const result = await client.listAuditLogs({ page, pageSize: limit });
        const { page: actualPage, total_pages: pages, total_rows: rows } = result.pagination;
        const count = result.audit_logs.length;
        if (
          actualPage !== page ||
          !Number.isSafeInteger(pages) ||
          !Number.isSafeInteger(rows) ||
          count > limit ||
          rows < count ||
          (count ? pages < page : page !== 1 || rows !== 0 || pages < 0 || pages > 1)
        )
          throw pollError('Turso returned invalid audit log pagination.');
        return result;
      };
      const now = Date.now();
      if (input.state == null) {
        await readPage(1, 1);
        return {
          events: [],
          updatedState: { organizationSlug, start: now, through: now, seen: [] }
        };
      }
      const saved = parseWithServiceError(
        stateSchema,
        input.state,
        'Invalid Turso audit checkpoint.'
      );
      if (saved.organizationSlug !== organizationSlug || saved.through < saved.start)
        throw pollError('The checkpoint is invalid for this Turso organization.');
      const through = now - 120_000;
      if (through <= saved.through) return { events: [] };
      const from = Math.max(saved.start, saved.through - overlap);
      const seen = new Map(saved.seen);
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      const finish = (gapEnd?: number) => {
        let start = Math.max(saved.start, gapEnd ?? saved.start);
        const recent = [...seen]
          .filter(([, at]) => at >= Math.max(start, through - overlap))
          .sort((a, b) => b[1] - a[1]);
        const firstDropped = recent[seenLimit];
        if (firstDropped) {
          // Close the entire boundary timestamp so forgetting deduplication
          // history cannot replay rows tied with the first dropped entry.
          start = Math.max(start, firstDropped[1] + 1);
          ctx.warn({
            message:
              'Turso audit polling shortened its late-arrival overlap to fit the checkpoint limit.',
            reason: 'turso_audit_overlap_limit',
            resumeFrom: new Date(start).toISOString()
          });
        }
        return {
          events: events.reverse(),
          updatedState: {
            organizationSlug,
            start,
            through,
            seen: recent.filter(([, at]) => at >= start)
          }
        };
      };
      let previousTime = Number.POSITIVE_INFINITY;
      for (let page = 1; page <= pageBudget; page++) {
        const result = await readPage(page, pageSize);
        for (const row of result.audit_logs) {
          const value = parseWithServiceError(
            output,
            {
              organizationSlug,
              code: row.code,
              message: row.message,
              origin: row.origin,
              author: row.author,
              createdAt: row.created_at,
              data: row.data ?? {}
            },
            'Turso returned an invalid audit entry.'
          );
          const at = Date.parse(value.createdAt);
          if (at > previousTime)
            throw pollError('Turso returned out-of-order audit log pages.');
          previousTime = at;
          if (at < from || at >= through) continue;
          const id = eventId(value);
          if (seen.has(id)) continue;
          seen.set(id, at);
          events.push({ payload: { ...value, eventId: id }, idempotencyKey: id });
        }
        if (previousTime < from || page >= result.pagination.total_pages) return finish();
      }
      // Page numbers shift as new logs arrive. Don't save an offset that can
      // silently skip rows; deliver what we read and explicitly close the gap.
      const gapEnd = Math.min(through, previousTime + 1);
      ctx.warn({
        message:
          'Turso audit polling reached 20 pages. Unread entries in the reported gap were skipped so the watch can continue.',
        reason: 'turso_audit_history_gap',
        gapFrom: new Date(from).toISOString(),
        gapThrough: new Date(gapEnd).toISOString()
      });
      return finish(gapEnd);
    }
  })
  .build();

export const auditLogCreated = SlateTrigger.create(spec, {
  key: 'audit_log_created',
  name: 'Audit Log Entry Created'
})
  .triggerGroup(auditEvents)
  .input(eventSchema)
  .output(output)
  .eventAttributes(['organizationSlug', 'code', 'origin'])
  .matches(value => eventSchema.safeParse(value).success)
  .map(async ({ input: { eventId, ...output } }) => ({
    id: eventId,
    type: 'audit.log.created',
    output
  }))
  .build();
