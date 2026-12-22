import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const pageSize = 250;
const intervalSeconds = 900;
const time = z.string().datetime({ offset: true });
const kind = z.enum(['created', 'updated']);
const organization = z.string().trim().min(1);
const record = z.object({
  id: z.string().min(1),
  created: time,
  modified: time,
  status: z.string().nullish(),
  number: z.string().nullish(),
  client: z.string().nullish(),
  display_name: z.string().nullish()
});
const payload = z.object({ kind, record, changedAt: time });
const page = z.object({ count: z.number().int().nonnegative(), results: z.array(record) });
const epochMicros = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const legacyMillis = z
  .number()
  .int()
  .positive()
  .max(Math.floor(Number.MAX_SAFE_INTEGER / 1000));
const pending = z
  .object({ startMicros: epochMicros, endMicros: epochMicros.nullable() })
  .or(
    z
      .object({ start: legacyMillis, end: legacyMillis.nullable() })
      .transform(({ start, end }) => ({
        startMicros: start * 1000,
        endMicros: end === null ? null : end * 1000
      }))
  )
  .refine(value => value.endMicros === null || value.endMicros > value.startMicros);
const stateSchema = z.object({
  organizationId: organization,
  created: pending,
  updated: pending
});

// Keep Elorus's microsecond resolution when distinguishing successive saved versions.
const micros = (value: string) =>
  Date.parse(value) * 1000 +
  Number((value.match(/\.(\d+)/)?.[1] ?? '').padEnd(6, '0').slice(3, 6));
const isoMicros = (value: number) =>
  `${new Date(Math.floor(value / 1000)).toISOString().slice(0, -1)}${String(value % 1000).padStart(3, '0')}Z`;

const recordEvents = (resource: 'invoice' | 'contact', name: string) => {
  let eventId = (value: z.infer<typeof payload>) =>
    JSON.stringify([resource, value.kind, value.record.id, micros(value.changedAt)]);
  let group = triggerGroup(spec, {
    key: `${resource}_events`,
    name: `${name} Events`,
    description: `New and modified ${resource} records in a selected Elorus organization.`,
    eventSchema: payload,
    selectionSchema: z.object({
      organizationId: organization.describe('The Elorus organization ID to watch.')
    })
  })
    .polling({
      intervalSeconds,
      pollEvents: async ctx => {
        let { organizationId } = parseWithServiceError(
          z.object({ organizationId: organization }),
          ctx.input.selection,
          'Select an Elorus organization to watch.'
        );
        let startMicros = Date.now() * 1000;
        let state =
          ctx.input.state == null
            ? {
                organizationId,
                created: { startMicros, endMicros: null },
                updated: { startMicros, endMicros: null }
              }
            : parseWithServiceError(
                stateSchema,
                ctx.input.state,
                'Invalid saved Elorus polling state.'
              );
        if (state.organizationId !== organizationId) {
          throw createApiServiceError(
            'The selected Elorus organization does not match the saved poll.'
          );
        }
        let client = new Client({ token: ctx.auth.token, organizationId });
        let cutoff = (Date.now() - 120_000) * 1000;
        let events: { payload: z.infer<typeof payload>; idempotencyKey: string }[] = [];
        for (let family of kind.options) {
          let cursor = state[family];
          for (let calls = 0; calls < 5 && cursor.startMicros < cutoff; calls++) {
            let end = Math.min(cursor.endMicros ?? cursor.startMicros + 3_600_000_000, cutoff);
            // Both API filters are inclusive. Close the interval one microsecond
            // before the next checkpoint so neighboring records never count.
            let after = isoMicros(cursor.startMicros);
            let before = isoMicros(end - 1);
            let params = {
              pageSize,
              ...(family === 'created'
                ? { createdAfter: after, createdBefore: before }
                : { modifiedAfter: after, modifiedBefore: before })
            };
            let response =
              resource === 'invoice'
                ? await client.listInvoices(params)
                : await client.listContacts(params);
            let result = parseWithServiceError(page, response, 'Invalid Elorus polling page.');

            // Page numbers shift as invoices and contacts are changed. Only advance
            // after reading a complete time slice; bisect and resume dense slices.
            if (result.count > result.results.length) {
              if (!result.results.length || end - cursor.startMicros <= 1) {
                throw createApiServiceError(
                  'Elorus cannot return a complete record timestamp partition.'
                );
              }
              cursor.endMicros =
                cursor.startMicros + Math.floor((end - cursor.startMicros) / 2);
              continue;
            }
            if (result.count !== result.results.length) {
              throw createApiServiceError(
                'Elorus returned an inconsistent polling page count.'
              );
            }
            for (let row of result.results) {
              let changedAt = family === 'created' ? row.created : row.modified;
              let value = micros(changedAt);
              if (value < cursor.startMicros || value >= end) {
                throw createApiServiceError(
                  'Elorus returned records outside the requested time partition.'
                );
              }
              if (family === 'updated' && value <= micros(row.created)) continue;
              let event = { kind: family, record: row, changedAt };
              events.push({ payload: event, idempotencyKey: eventId(event) });
            }
            cursor.startMicros = end;
            if (cursor.endMicros === end) cursor.endMicros = null;
          }
        }
        return { events, updatedState: state };
      }
    })
    .routingMatchers(async () => [])
    .build();

  let trigger = (family: z.infer<typeof kind>, label: string) =>
    SlateTrigger.create(spec, { key: `${resource}_${family}`, name: `${name} ${label}` })
      .triggerGroup(group)
      .input(payload)
      .output(z.object({ recordId: z.string(), changedAt: time, record }))
      .eventAttributes(['recordId'])
      .matches(value => payload.safeParse(value).data?.kind === family)
      .map(async ctx => ({
        type: `${resource}.${family}`,
        id: eventId(ctx.input),
        output: {
          recordId: ctx.input.record.id,
          changedAt: ctx.input.changedAt,
          record: ctx.input.record
        }
      }))
      .build();
  return {
    group,
    created: trigger('created', 'Created'),
    updated: trigger('updated', 'Updated')
  };
};

export const invoices = recordEvents('invoice', 'Invoice');
export const contacts = recordEvents('contact', 'Contact');
