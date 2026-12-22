import { createHash } from 'node:crypto';
import { SlateTrigger, triggerGroup } from '@slates/provider';
import { z } from 'zod';
import { postgresServiceError } from '../lib/errors';
import { createClient, escapeIdentifier, qualifiedTableName } from '../lib/helpers';
import { spec } from '../spec';

const pageSize = 100;
const identifier = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,62}$/);
const rowIdSchema = z
  .string()
  .regex(/^(?:0|-?[1-9][0-9]{0,18})$/)
  .refine(value => {
    // A refinement can run even after a regex check fails.
    if (!/^(?:0|-?[1-9][0-9]{0,18})$/.test(value)) return false;
    const id = BigInt(value);
    return id >= -(1n << 63n) && id < 1n << 63n;
  });
const selectionSchema = z.object({
  schema: identifier.describe('Exact schema name, as listed by List Schemas.'),
  table: identifier.describe('Exact name of the append-only table, as listed by List Tables.'),
  keyColumn: identifier.describe(
    'Single-column bigint primary key. Rows must become visible in increasing key order.'
  )
});
const outputSchema = selectionSchema.extend({
  database: z.string(),
  rowId: rowIdSchema.describe('Primary key value as a decimal string, without precision loss.')
});
const eventSchema = outputSchema.extend({
  type: z.literal('row.appended'),
  eventId: z.string()
});
const stateSchema = z.object({
  source: z.string(),
  lastId: rowIdSchema.nullable()
});

export const appendOnlyRows = triggerGroup(spec, {
  key: 'append_only_rows',
  name: 'Append-only Table',
  description:
    'Watch an append-only PostgreSQL table with a commit-ordered bigint primary key.',
  selectionSchema,
  eventSchema
})
  .routingMatchers(async ({ auth }) => [
    { host: auth.host, port: auth.port, database: auth.database, username: auth.username }
  ])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const { auth, config, input } = ctx;
      const selected = selectionSchema.safeParse(input.selection);
      if (!selected.success)
        throw postgresServiceError('Choose a schema, table and bigint primary key to watch.');
      const { schema, table, keyColumn } = selected.data;
      // Short ASCII identifiers survive PostgreSQL identifier length limits and are separately quoted.
      const relation = qualifiedTableName(table, schema);
      const key = `watched.${escapeIdentifier(keyColumn)}`;
      const source = createHash('sha256')
        .update(
          JSON.stringify([
            auth.host,
            auth.port,
            auth.database,
            auth.username,
            schema,
            table,
            keyColumn
          ])
        )
        .digest('hex');
      const saved = stateSchema.safeParse(input.state);
      if (input.state != null && !saved.success)
        throw postgresServiceError('Invalid table checkpoint.');
      const previous = saved.success && saved.data.source === source ? saved.data : null;
      const client = createClient(auth, config);
      const read = async (sql: string) => {
        const results = await client.multiQuery(
          [
            'BEGIN READ ONLY',
            "SET LOCAL statement_timeout = '5s'",
            'SET LOCAL search_path = pg_catalog',
            sql,
            'COMMIT'
          ],
          7500
        );
        const result = results[3];
        if (!result) throw postgresServiceError('Invalid PostgreSQL query response.');
        return result.rows;
      };

      // LIMIT alone can scan and sort a whole table. Admit only an ordinary table
      // with a usable bigint primary-key index on this exact column. The ASCII
      // selection cannot escape these string literals, including regclass input.
      const eligible = await read(`
        SELECT true AS eligible
        FROM pg_index i
        JOIN pg_class c ON c.oid = i.indrelid
        JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = i.indkey[0]
        WHERE c.oid = to_regclass('${relation}') AND c.relkind = 'r'
          AND i.indisprimary AND i.indisvalid AND i.indisready AND i.indnkeyatts = 1
          AND a.attname = '${keyColumn}' AND a.atttypid = 'pg_catalog.int8'::regtype
        LIMIT 1
      `);
      if (eligible[0]?.eligible !== true) {
        throw postgresServiceError(
          'Select an ordinary PostgreSQL table with a single-column bigint primary key.'
        );
      }

      // The client uses PostgreSQL's simple-query protocol. The only interpolated
      // scalar is a validated, canonical bigint; the quotes handle the signed minimum.
      const predicate =
        previous?.lastId != null ? `WHERE ${key} > '${previous.lastId}'::bigint` : '';
      const direction = previous ? 'ASC' : 'DESC';
      const limit = previous ? pageSize : 1;
      const rows = z
        .array(z.object({ row_id: rowIdSchema }))
        .max(limit)
        .safeParse(
          await read(
            `SELECT ${key}::text AS row_id FROM ONLY ${relation} AS watched ${predicate} ORDER BY ${key} ${direction} LIMIT ${limit}`
          )
        );
      if (!rows.success) throw postgresServiceError('Invalid PostgreSQL row key response.');

      if (!previous) {
        return { events: [], updatedState: { source, lastId: rows.data[0]?.row_id ?? null } };
      }
      let lastId = previous.lastId;
      const events = rows.data.map(({ row_id: rowId }) => {
        if (lastId != null && BigInt(rowId) <= BigInt(lastId)) {
          throw postgresServiceError('PostgreSQL returned row keys out of order.');
        }
        lastId = rowId;
        const eventId = `${source}:${rowId}`;
        const payload = {
          type: 'row.appended' as const,
          eventId,
          database: auth.database,
          ...selected.data,
          rowId
        };
        return { payload, idempotencyKey: eventId };
      });
      return { events, updatedState: { source, lastId } };
    }
  })
  .build();

export const rowAppended = SlateTrigger.create(spec, {
  key: 'row_appended',
  name: 'Row Appended',
  description: 'Fires for each newly visible row in the selected append-only table.'
})
  .triggerGroup(appendOnlyRows)
  .input(eventSchema)
  .output(outputSchema)
  .eventAttributes(['database', 'schema', 'table', 'rowId'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input: { type, eventId, ...output } }) => ({ type, id: eventId, output }))
  .build();
