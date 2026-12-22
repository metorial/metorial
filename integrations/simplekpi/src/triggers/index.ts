import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';
import { utcTimestamp } from './timestamps';

const dayMs = 86_400_000;
const overlapMs = 30 * 60_000;
const pageSize = 500;
const maxPages = 21;
const selectionSchema = z.object({
  kpiId: z
    .number()
    .int()
    .positive()
    .optional()
    .describe('Limit results to one KPI from List KPIs.')
});
const entrySchema = z.object({
  id: z.number().int().positive(),
  user_id: z.number().int().positive(),
  kpi_id: z.number().int().positive(),
  entry_date: z.string().min(1),
  actual: z.number().nullish(),
  target: z.number().nullish(),
  notes: z.string().nullish(),
  created_at: utcTimestamp,
  updated_at: utcTimestamp.nullish()
});
const outputSchema = z.object({
  entryId: z.number(),
  userId: z.number(),
  kpiId: z.number(),
  entryDate: z.string(),
  actual: z.number().nullable(),
  target: z.number().nullable(),
  notes: z.string().nullable(),
  changedAt: z.iso.datetime()
});
const eventSchema = outputSchema.extend({
  kind: z.enum(['kpi_entry.created', 'kpi_entry.updated'])
});
const checkpointSchema = z.object({
  subdomain: z.string(),
  email: z.string(),
  kpiId: selectionSchema.shape.kpiId,
  activatedAt: z.number().int().nonnegative(),
  through: z.number().int().nonnegative()
});
type KpiEvent = z.infer<typeof eventSchema>;
const eventId = ({ kind, entryId, changedAt }: KpiEvent) => `${kind}:${entryId}:${changedAt}`;

export const kpiEntries = triggerGroup(spec, {
  key: 'kpi_entries',
  name: 'KPI Entries',
  description: 'Watch for newly created or edited KPI entries in recent reporting periods.',
  selectionSchema,
  eventSchema
})
  .routingMatchers(async ({ auth, config }) => [
    { subdomain: config.subdomain.toLowerCase(), email: auth.email }
  ])
  .polling({
    intervalSeconds: 900,
    async pollEvents({ auth, config, input }) {
      const { kpiId } = parseWithServiceError(
        selectionSchema,
        input.selection ?? {},
        'Select a valid SimpleKPI KPI ID.'
      );
      const scope = {
        subdomain: config.subdomain.toLowerCase(),
        email: auth.email,
        ...(kpiId === undefined ? {} : { kpiId })
      };
      const through = Date.now();
      const previous =
        input.state == null
          ? null
          : parseWithServiceError(
              checkpointSchema,
              input.state,
              'Invalid KPI entry checkpoint.'
            );
      if (
        previous &&
        (previous.subdomain !== scope.subdomain ||
          previous.email !== scope.email ||
          previous.kpiId !== kpiId ||
          previous.activatedAt > previous.through)
      ) {
        throw createApiServiceError(
          'The KPI entry checkpoint does not match this connection.'
        );
      }
      if (previous && through <= previous.through) return { events: [] };
      const activatedAt = previous?.activatedAt ?? through;
      const previousThrough = previous?.through ?? through;
      const overlap = through - previousThrough < 23 * 60 * 60_000 ? overlapMs : 0;
      const since = Math.max(activatedAt, previousThrough - overlap);
      // The reporting-date filter must cover the whole change interval, even
      // when the oldest watched reporting date rolls over between polls.
      const dateFrom = new Date(since - 30 * dayMs).toISOString().slice(0, 10);
      const dateTo = new Date(through + dayMs).toISOString().slice(0, 10);
      const client = new Client({ ...auth, ...scope });
      const events = new Map<string, { payload: KpiEvent; idempotencyKey: string }>();

      for (let page = 1; page <= maxPages; page++) {
        const rows = await client.listKpiEntries({
          kpiid: kpiId,
          dateFrom,
          dateTo,
          rows: pageSize,
          page
        });
        if (page === maxPages && rows.length > 0) break;
        for (const raw of rows) {
          const row = parseWithServiceError(
            entrySchema,
            raw,
            'SimpleKPI returned an invalid KPI entry.'
          );
          if (kpiId !== undefined && row.kpi_id !== kpiId)
            throw createApiServiceError('SimpleKPI returned an entry for a different KPI.');
          const base = {
            entryId: row.id,
            userId: row.user_id,
            kpiId: row.kpi_id,
            entryDate: row.entry_date,
            actual: row.actual ?? null,
            target: row.target ?? null,
            notes: row.notes ?? null
          };
          const add = (kind: KpiEvent['kind'], changedAt: string) => {
            const millis = Date.parse(changedAt);
            if (millis < since || millis >= through) return;
            const payload = { ...base, kind, changedAt };
            const idempotencyKey = eventId(payload);
            events.set(idempotencyKey, { payload, idempotencyKey });
          };
          add('kpi_entry.created', row.created_at);
          if (row.updated_at && row.updated_at > row.created_at)
            add('kpi_entry.updated', row.updated_at);
        }

        if (rows.length < pageSize) {
          return {
            events: [...events.values()].sort((left, right) =>
              left.payload.changedAt.localeCompare(right.payload.changedAt)
            ),
            updatedState: { ...scope, activatedAt, through }
          };
        }
      }

      throw createApiServiceError(
        'The SimpleKPI reporting window exceeds 10,000 rows. Select one KPI to reduce the results.'
      );
    }
  })
  .build();

const entryTrigger = (
  key: string,
  name: string,
  description: string,
  kind: KpiEvent['kind']
) =>
  SlateTrigger.create(spec, { key, name, description })
    .triggerGroup(kpiEntries)
    .input(eventSchema.extend({ kind: z.literal(kind) }))
    .output(outputSchema)
    .eventAttributes(['entryId', 'kpiId', 'userId'])
    .matches(payload => {
      const parsed = eventSchema.safeParse(payload);
      return parsed.success && parsed.data.kind === kind;
    })
    .map(async ({ input: { kind: type, ...output } }) => ({
      type,
      id: eventId({ kind: type, ...output }),
      output
    }))
    .build();

export const kpiEntryCreated = entryTrigger(
  'kpi_entry_created',
  'KPI Entry Created',
  'A KPI entry was created for a recent reporting period.',
  'kpi_entry.created'
);
export const kpiEntryUpdated = entryTrigger(
  'kpi_entry_updated',
  'KPI Entry Updated',
  'A KPI entry for a recent reporting period was edited.',
  'kpi_entry.updated'
);
