import { SlateTrigger, triggerGroup } from 'slates';
import { z } from 'zod';
import { CoupaClient } from '../lib/client';
import { instance, requireValue } from '../lib/contracts';
import { spec } from '../spec';

const pageSize = 50;
const requestLimit = 19;
const settle = 60_000;
const overlap = 120_000;
const window = 3_600_000;
const maximumId = Number.MAX_SAFE_INTEGER;
const id = z.number().int().positive().max(maximumId);
const cutoff = z.number().int().min(0).max(253402300799000).multipleOf(1000);
const stamp = z.iso.datetime({ offset: true });
const documentType = z.enum(['purchase_order', 'invoice']);
const rangeSchema = z.object({ min: id, max: id }).refine(range => range.min <= range.max);
type Range = z.infer<typeof rangeSchema>;
const width = (range: Range) => range.max - range.min + 1;
const rangeStackSchema = z
  .array(rangeSchema)
  .min(1)
  .max(54)
  .refine(stack => {
    const sorted = [...stack].sort((a, b) => a.min - b.min);
    if (sorted.some((range, i) => i > 0 && range.min <= (sorted[i - 1]?.max ?? 0)))
      return false;
    // The range on top (including any of its pending descendants) can be no
    // wider than its deferred sibling. These invariants bound the stack depth.
    let pendingWidth = 0;
    for (const range of [...stack].reverse()) {
      if (pendingWidth > width(range)) return false;
      pendingWidth += width(range);
    }
    return true;
  });
const stateSchema = z
  .object({
    instanceUrl: z.string().url().max(2048),
    documentType,
    start: cutoff,
    through: cutoff,
    pending: z.object({ since: cutoff, through: cutoff, ranges: rangeStackSchema }).optional()
  })
  .refine(
    ({ start, through, pending }) =>
      through >= start &&
      (!pending ||
        (pending.since === Math.max(start, through - overlap) &&
          pending.through > through &&
          pending.through - through <= window))
  );
const eventSchema = z.object({
  instanceUrl: z.string().url(),
  documentType,
  documentId: id,
  documentNumber: z.string().nullish(),
  status: z.string().min(1),
  updatedAt: stamp
});
const rowSchema = z.object({
  id,
  status: eventSchema.shape.status,
  'updated-at': stamp.optional(),
  updated_at: stamp.optional(),
  'po-number': z.string().nullish(),
  po_number: z.string().nullish(),
  'invoice-number': z.string().nullish(),
  invoice_number: z.string().nullish()
});

const iso = (value: number) => new Date(value).toISOString();
const queryDate = (value: number) => iso(value).replace('.000Z', 'Z');
const eventId = (event: z.infer<typeof eventSchema>) =>
  `${event.documentId}:${event.updatedAt}`;

type DocumentFamily = {
  resource: 'purchase_orders' | 'invoices';
  documentType: 'purchase_order' | 'invoice';
  groupKey: string;
  groupName: string;
  triggerKey: string;
  triggerName: string;
  eventType: string;
  numberField: 'po_number' | 'invoice_number';
};

function documentChanges(family: DocumentFamily) {
  const group = triggerGroup(spec, {
    key: family.groupKey,
    name: family.groupName,
    description: `Watch the latest visible versions of Coupa ${family.resource.replace('_', ' ')}.`,
    eventSchema
  })
    .polling({
      intervalSeconds: 900,
      pollEvents: async ctx => {
        const client = CoupaClient.from({ auth: ctx.auth, config: ctx.config });
        const instanceUrl = client.instanceUrl;
        const now = Math.floor(Date.now() / 1000) * 1000;
        const identity = { instanceUrl, documentType: family.documentType };
        const saved = stateSchema.safeParse(
          ctx.input.state ?? { ...identity, start: now, through: now }
        );
        requireValue(
          saved.success &&
            saved.data.instanceUrl === instanceUrl &&
            saved.data.documentType === identity.documentType,
          'Coupa document checkpoint does not match the connected instance and document type.'
        );
        // The first poll verifies permissions with a one-second range;
        // it does not backfill documents changed before activation.
        const baseline = ctx.input.state === null;
        const { start, through: committed, pending } = saved.data;
        const through = baseline
          ? now
          : (pending?.through ?? Math.min(now - settle, committed + window));
        if (!baseline && (through <= committed || through > now - settle))
          return { events: [] };
        const since = baseline
          ? now - 1000
          : (pending?.since ?? Math.max(start, committed - overlap));
        const ranges = pending ? [...pending.ranges] : [{ min: 1, max: maximumId }];
        const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
        for (let request = 0; request < requestLimit; request++) {
          const range = ranges.pop();
          if (!range) break;
          const rows = await client.listResources(family.resource, {
            limit: pageSize,
            fields: ['id', 'status', 'updated_at', family.numberField],
            filters: {
              'updated_at[gt_or_eq]': queryDate(since),
              'updated_at[lt]': queryDate(through),
              ...(range.min === 1 ? {} : { 'id[gt_or_eq]': String(range.min) }),
              ...(range.max === maximumId ? {} : { 'id[lt_or_eq]': String(range.max) })
            }
          });
          const parsed = rowSchema.array().safeParse(rows);
          requireValue(
            parsed.success &&
              rows.length <= pageSize &&
              new Set(rows.map(row => row.id)).size === rows.length &&
              rows.every(row => row.id >= range.min && row.id <= range.max),
            'Coupa returned malformed or out-of-range document data.'
          );
          const payloads = parsed.data.map(row => {
            const value = row['updated-at'] ?? row.updated_at;
            const at = Date.parse(value ?? '');
            requireValue(
              at >= since && at < through,
              'Coupa returned an out-of-window update timestamp.'
            );
            return {
              ...identity,
              documentId: row.id,
              documentNumber:
                family.numberField === 'po_number'
                  ? (row['po-number'] ?? row.po_number)
                  : (row['invoice-number'] ?? row.invoice_number),
              status: row.status,
              updatedAt: iso(at)
            };
          });
          if (baseline) break;
          if (rows.length === pageSize) {
            // Split full pages into disjoint ID ranges without assuming an
            // undocumented sort order or shifting offsets in a mutable list.
            const ids = payloads.map(row => row.documentId).sort((a, b) => a - b);
            const pivot = ids[Math.floor(ids.length / 2)];
            requireValue(
              pivot !== undefined && pivot > range.min,
              'Coupa did not provide a valid split point.'
            );
            const lower = { min: range.min, max: pivot - 1 };
            const upper = { min: pivot, max: range.max };
            // Completing the smaller range first bounds deferred work even
            // when Coupa returns very uneven sample IDs on full pages.
            if (width(lower) <= width(upper)) ranges.push(upper, lower);
            else ranges.push(lower, upper);
          } else {
            for (const payload of payloads)
              events.push({ payload, idempotencyKey: eventId(payload) });
          }
        }
        return {
          events,
          updatedState: ranges.length
            ? { ...identity, start, through: committed, pending: { since, through, ranges } }
            : { ...identity, start, through }
        };
      }
    })
    .routingMatchers(async ctx => [
      { instanceUrl: instance(ctx.auth.instanceUrl ?? ctx.config.instanceUrl) }
    ])
    .build();

  const trigger = SlateTrigger.create(spec, {
    key: family.triggerKey,
    name: family.triggerName,
    description: `Receive the latest visible version of a new or updated Coupa ${family.triggerName
      .replace(/ Changed$/, '')
      .toLowerCase()}.`
  })
    .triggerGroup(group)
    .input(eventSchema)
    .output(eventSchema)
    .eventAttributes(['documentType', 'documentId', 'status'])
    .matches(payload => {
      const event = eventSchema.safeParse(payload);
      return event.success && event.data.documentType === family.documentType;
    })
    .map(async ({ input }) => ({ type: family.eventType, id: eventId(input), output: input }))
    .build();
  return { group, trigger };
}

export const purchaseOrderChanges = documentChanges({
  resource: 'purchase_orders',
  documentType: 'purchase_order',
  groupKey: 'purchase_order_changes',
  groupName: 'Purchase Order Changes',
  triggerKey: 'purchase_order_changed',
  triggerName: 'Purchase Order Changed',
  eventType: 'purchase_order.changed',
  numberField: 'po_number'
});

export const invoiceChanges = documentChanges({
  resource: 'invoices',
  documentType: 'invoice',
  groupKey: 'invoice_changes',
  groupName: 'Invoice Changes',
  triggerKey: 'invoice_changed',
  triggerName: 'Invoice Changed',
  eventType: 'invoice.changed',
  numberField: 'invoice_number'
});
