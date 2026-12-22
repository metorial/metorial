import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { SevdeskClient } from '../lib/client';
import { spec } from '../spec';

const kind = z.enum(['created', 'updated']);
const date = z.string().datetime({ offset: true });
const id = z.union([z.string().min(1), z.number().int().positive()]).transform(String);
const record = z.object({
  id,
  create: date,
  update: date,
  invoiceNumber: z.string().nullish(),
  customerNumber: z.string().nullish(),
  name: z.string().nullish(),
  status: z.union([z.string(), z.number()]).nullish()
});
const payload = z.object({ kind, row: record, changedAt: date });
const count = z
  .union([z.number(), z.string().regex(/^\d+$/).transform(Number)])
  .pipe(z.number().int().nonnegative());
const page = z.object({ objects: z.array(record), total: count });
const epochSeconds = z.number().int().min(1).max(8_640_000_000_000);
const pending = z
  .object({ start: epochSeconds, end: epochSeconds.nullable() })
  .refine(value => value.end === null || value.end > value.start);
const stateSchema = z.object({ created: pending, updated: pending });

const recordEvents = (object: 'Invoice' | 'Contact', resource: 'invoice' | 'contact') => {
  let eventId = (value: z.infer<typeof payload>) =>
    JSON.stringify([
      resource,
      value.kind,
      value.row.id,
      new Date(value.changedAt).toISOString()
    ]);
  let group = triggerGroup(spec, {
    key: `${resource}_events`,
    name: `${object} Events`,
    description: `New and modified ${resource} records in your sevDesk account.`,
    eventSchema: payload
  })
    .polling({
      intervalSeconds: 900,
      pollEvents: async ctx => {
        let now = Math.floor(Date.now() / 1000);
        let state =
          ctx.input.state == null
            ? { created: { start: now, end: null }, updated: { start: now, end: null } }
            : parseWithServiceError(
                stateSchema,
                ctx.input.state,
                'Invalid saved sevDesk polling state.'
              );
        let client = new SevdeskClient(ctx.auth);
        let cutoff = now - 120;
        let events: { payload: z.infer<typeof payload>; idempotencyKey: string }[] = [];
        for (let family of kind.options) {
          let cursor = state[family];
          for (let calls = 0; calls < 5 && cursor.start < cutoff; calls++) {
            let end = cursor.end ?? Math.min(cursor.start + 3600, cutoff);
            let after = cursor.start - 1;
            let response = await client.listRecordWindow(
              object,
              family === 'created'
                ? { createAfter: after, createBefore: end }
                : { updateAfter: after, updateBefore: end }
            );
            let result = parseWithServiceError(
              page,
              response,
              'Invalid sevDesk polling page.'
            );

            // The timestamp filters use whole seconds. Split a full partition
            // instead of relying on offsets in a mutable result set.
            if (result.total > result.objects.length) {
              if (!result.objects.length || end - cursor.start <= 1) {
                throw createApiServiceError(
                  'sevDesk cannot return a complete record timestamp partition.'
                );
              }
              cursor.end = cursor.start + Math.floor((end - cursor.start) / 2);
              continue;
            }
            if (result.total !== result.objects.length) {
              throw createApiServiceError(
                'sevDesk returned an inconsistent polling page count.'
              );
            }
            for (let row of result.objects) {
              let changedAt = family === 'created' ? row.create : row.update;
              let seconds = Date.parse(changedAt) / 1000;
              if (seconds < after || seconds > end) {
                throw createApiServiceError(
                  'sevDesk returned records outside the requested time partition.'
                );
              }
              if (seconds < cursor.start || seconds >= end) continue;
              if (family === 'updated' && seconds * 1000 <= Date.parse(row.create)) continue;
              let event = { kind: family, row, changedAt };
              events.push({ payload: event, idempotencyKey: eventId(event) });
            }
            cursor.start = end;
            cursor.end = null;
          }
        }
        return { events, updatedState: state };
      }
    })
    .routingMatchers(async () => [])
    .build();

  let trigger = (family: z.infer<typeof kind>, label: string) =>
    SlateTrigger.create(spec, { key: `${resource}_${family}`, name: `${object} ${label}` })
      .triggerGroup(group)
      .input(payload)
      .output(z.object({ recordId: z.string(), changedAt: date, record }))
      .eventAttributes(['recordId'])
      .matches(value => payload.safeParse(value).data?.kind === family)
      .map(async ctx => ({
        type: `${resource}.${family}`,
        id: eventId(ctx.input),
        output: {
          recordId: ctx.input.row.id,
          changedAt: ctx.input.changedAt,
          record: ctx.input.row
        }
      }))
      .build();
  return {
    group,
    created: trigger('created', 'Created'),
    updated: trigger('updated', 'Updated')
  };
};

export const invoices = recordEvents('Invoice', 'invoice');
export const contacts = recordEvents('Contact', 'contact');
