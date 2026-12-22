import { createApiServiceError, SlateTrigger, triggerGroup } from 'slates';
import { z } from 'zod';
import { normalizeOdooInstanceUrl, type OdooDomainFilter } from '../lib/client';
import { createClient, type OdooContext } from '../lib/helpers';
import { spec } from '../spec';

const pageSize = 200;
const visibilityDelayMs = 120_000;
const modelSchema = z.enum(['res.partner', 'sale.order']);
const selectionSchema = z.object({
  model: modelSchema.describe('Watch contacts (res.partner) or sales orders (sale.order).')
});
const idSchema = z.number().int().positive();
const outputSchema = z.object({
  model: modelSchema,
  recordId: idSchema,
  displayName: z.string().nullable(),
  writeDate: z.iso.datetime()
});
const identitySchema = z.object({
  instanceUrl: z.string(),
  database: z.string(),
  uid: idSchema
});
const eventSchema = outputSchema.extend({ connection: identitySchema });
const odooTimestamp = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/)
  .refine(value => z.iso.datetime().safeParse(value.replace(' ', 'T') + 'Z').success);
const checkpointSchema = identitySchema.extend({
  version: z.literal(1),
  model: modelSchema,
  writeDate: odooTimestamp,
  recordId: z.number().int().nonnegative()
});
const recordSchema = z.object({
  id: idSchema,
  write_date: odooTimestamp,
  display_name: z.union([z.string(), z.literal(false)])
});
const fields = ['id', 'write_date', 'display_name'];

const getIdentity = (ctx: OdooContext) => ({
  instanceUrl: normalizeOdooInstanceUrl(
    ctx.auth.transport !== undefined ? ctx.auth.instanceUrl : ctx.config.instanceUrl
  ),
  database:
    (ctx.auth.transport !== undefined ? ctx.auth.database : ctx.config.database)?.trim() ?? '',
  uid: ctx.auth.uid
});
const formatOdoo = (ms: number) => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
const eventId = ({ connection, model, recordId, writeDate }: z.infer<typeof eventSchema>) =>
  JSON.stringify([connection.instanceUrl, connection.database, model, recordId, writeDate]);

export const recordChanges = triggerGroup(spec, {
  key: 'record_changes',
  name: 'Record Changes',
  description: 'Watch records for visible changes in Odoo Contacts or Sales.',
  selectionSchema,
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const selection = selectionSchema.safeParse(ctx.input.selection);
      if (!selection.success)
        throw createApiServiceError('Select Contacts or Sales Orders to watch.');
      const { model } = selection.data;
      const connection = getIdentity(ctx);
      if (ctx.input.state == null) {
        return {
          events: [],
          updatedState: {
            ...connection,
            version: 1,
            model,
            writeDate: formatOdoo(Date.now()),
            recordId: 0
          }
        };
      }

      const saved = checkpointSchema.safeParse(ctx.input.state);
      if (
        !saved.success ||
        saved.data.model !== model ||
        saved.data.instanceUrl !== connection.instanceUrl ||
        saved.data.database !== connection.database ||
        saved.data.uid !== connection.uid
      ) {
        throw createApiServiceError(
          'The Odoo record checkpoint does not match this connection and model.'
        );
      }
      const state = saved.data;
      const before = formatOdoo(Date.now() - visibilityDelayMs);
      if (before <= state.writeDate) return { events: [] };

      const search = async (domain: OdooDomainFilter, order: string) => {
        const options = { fields, limit: pageSize, order, context: { active_test: false } };
        const raw = await createClient(ctx).callModelMethod({
          model,
          method: 'search_read',
          arguments: { domain, ...options },
          legacyArguments: [domain],
          legacyKeywordArguments: options
        });
        const records = z.array(recordSchema).max(pageSize).safeParse(raw);
        if (!records.success)
          throw createApiServiceError('Odoo returned an invalid change page.');
        return records.data;
      };
      const outside = () =>
        createApiServiceError('Odoo returned records outside the ordered change window.');
      const nextSecond = (value: string) =>
        formatOdoo(Date.parse(`${value.replace(' ', 'T')}Z`) + 1000);

      // Odoo stores microseconds but returns whole seconds, so IDs are only a safe
      // cursor inside a single second.
      const drain = async (second: string, afterId: number) => {
        const rows = await search(
          [
            ['write_date', '>=', second],
            ['write_date', '<', nextSecond(second)],
            ['id', '>', afterId]
          ],
          'id asc'
        );
        let recordId = afterId;
        for (const row of rows) {
          if (row.write_date !== second || row.id <= recordId) throw outside();
          recordId = row.id;
        }
        return rows.length < pageSize
          ? { rows, writeDate: nextSecond(second), recordId: 0 }
          : { rows, writeDate: second, recordId };
      };
      const scan = async (from: string) => {
        const rows = await search(
          [
            ['write_date', '>=', from],
            ['write_date', '<', before]
          ],
          'write_date asc, id asc'
        );
        let previous = from;
        for (const row of rows) {
          if (row.write_date < previous || row.write_date >= before) throw outside();
          previous = row.write_date;
        }
        if (rows.length < pageSize) return { rows, writeDate: before, recordId: 0 };
        const last = await drain(previous, 0);
        return {
          ...last,
          rows: [...rows.filter(row => row.write_date < previous), ...last.rows]
        };
      };

      const next =
        state.recordId > 0
          ? await drain(state.writeDate, state.recordId)
          : await scan(state.writeDate);
      const events = next.rows.map(row => {
        const payload = {
          model,
          connection,
          recordId: row.id,
          displayName: row.display_name === false ? null : row.display_name,
          writeDate: `${row.write_date.replace(' ', 'T')}Z`
        };
        return { payload, idempotencyKey: eventId(payload) };
      });
      return {
        events,
        updatedState: { ...state, writeDate: next.writeDate, recordId: next.recordId }
      };
    }
  })
  .routingMatchers(async ctx => [getIdentity(ctx)])
  .build();

const changed = (
  model: z.infer<typeof modelSchema>,
  key: string,
  name: string,
  type: string
) =>
  SlateTrigger.create(spec, {
    key,
    name,
    description: `Runs when a visible ${name.toLowerCase().replace(' changed', '')} is created or edited.`
  })
    .triggerGroup(recordChanges)
    .input(eventSchema)
    .output(outputSchema)
    .eventAttributes(['model', 'recordId'])
    .matches(payload => {
      const event = eventSchema.safeParse(payload);
      return event.success && event.data.model === model;
    })
    .map(async ({ input }) => {
      const { connection: _connection, ...output } = input;
      return { type, id: eventId(input), output };
    })
    .build();

export const contactChanged = changed(
  'res.partner',
  'contact_changed',
  'Contact Changed',
  'contact.changed'
);
export const salesOrderChanged = changed(
  'sale.order',
  'sales_order_changed',
  'Sales Order Changed',
  'sales_order.changed'
);
