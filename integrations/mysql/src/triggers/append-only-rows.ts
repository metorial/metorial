import { createHash } from 'node:crypto';
import { SlateTrigger, triggerGroup } from 'slates';
import { z } from 'zod';
import { mysqlServiceError } from '../lib/errors';
import { createClient, escapeIdentifier, qualifiedTableName } from '../lib/helpers';
import { spec } from '../spec';

const pageSize = 500;
const identifier = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,63}$/);
const digits = /^(?:0|-?[1-9][0-9]{0,19})$/;
const rowId = z
  .string()
  .refine(
    value => digits.test(value) && BigInt(value) >= -(1n << 63n) && BigInt(value) < 1n << 64n
  );
const selectionSchema = z.object({
  table: identifier.describe('Exact append-only table name in the connected database.'),
  keyColumn: identifier.describe(
    'Single-column BIGINT primary key visible in increasing order.'
  )
});
const outputSchema = selectionSchema.extend({
  database: identifier,
  rowId: rowId.describe('Primary key value as a decimal string.')
});
const eventSchema = outputSchema.extend({ eventId: z.string() });
const stateSchema = z.object({ source: z.string(), lastId: rowId.nullable() });
const uuid = z.string().uuid();

export const appendOnlyRows = triggerGroup(spec, {
  key: 'append_only_rows',
  name: 'Append-only Table',
  description:
    'Watch row IDs in an append-only MySQL table with a commit-ordered primary key.',
  selectionSchema,
  eventSchema
})
  .routingMatchers(async ({ auth }) => [
    { host: auth.host, port: auth.port, database: auth.database, username: auth.username }
  ])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ({ auth, config, input }) => {
      const selected = selectionSchema.safeParse(input.selection);
      const database = identifier.safeParse(auth.database || config.defaultDatabase);
      if (!selected.success || !database.success) {
        throw mysqlServiceError(
          'Select a MySQL database, table, and BIGINT primary key to watch.'
        );
      }
      const { table, keyColumn } = selected.data;
      const db = database.data;
      const relation = qualifiedTableName(table, db);
      const key = `watched.${escapeIdentifier(keyColumn)}`;
      const client = createClient(auth, config);
      const saved = stateSchema.safeParse(input.state);
      if (input.state != null && !saved.success)
        throw mysqlServiceError('Invalid MySQL checkpoint.');

      // Only fixed metadata checks and a bounded primary-index read. The
      // exact ASCII identifiers above are safe in both names and literals.
      return client.withQuerySession(async query => {
        const eligibility = await query(
          `
        SELECT /*+ MAX_EXECUTION_TIME(5000) */ @@server_uuid AS server_id
        FROM information_schema.TABLES t
        JOIN information_schema.COLUMNS c
          ON c.TABLE_SCHEMA = '${db}' AND c.TABLE_NAME = '${table}'
          AND CAST(c.TABLE_SCHEMA AS BINARY) = CAST(t.TABLE_SCHEMA AS BINARY)
          AND CAST(c.TABLE_NAME AS BINARY) = CAST(t.TABLE_NAME AS BINARY)
          AND c.COLUMN_NAME = '${keyColumn}'
        JOIN information_schema.STATISTICS s
          ON s.TABLE_SCHEMA = '${db}' AND s.TABLE_NAME = '${table}'
          AND CAST(s.TABLE_SCHEMA AS BINARY) = CAST(t.TABLE_SCHEMA AS BINARY)
          AND CAST(s.TABLE_NAME AS BINARY) = CAST(t.TABLE_NAME AS BINARY)
          AND s.INDEX_NAME = 'PRIMARY' AND s.SEQ_IN_INDEX = 1
          AND s.COLUMN_NAME = c.COLUMN_NAME AND s.INDEX_TYPE = 'BTREE'
        WHERE t.TABLE_SCHEMA = '${db}' AND t.TABLE_NAME = '${table}'
          AND CAST(t.TABLE_SCHEMA AS BINARY) = '${db}' AND CAST(t.TABLE_NAME AS BINARY) = '${table}'
          AND t.TABLE_TYPE = 'BASE TABLE' AND t.ENGINE = 'InnoDB' AND c.DATA_TYPE = 'bigint'
          AND NOT EXISTS (
            SELECT 1 FROM information_schema.STATISTICS
            WHERE TABLE_SCHEMA = '${db}' AND TABLE_NAME = '${table}'
              AND CAST(TABLE_SCHEMA AS BINARY) = '${db}' AND CAST(TABLE_NAME AS BINARY) = '${table}'
              AND INDEX_NAME = 'PRIMARY' AND SEQ_IN_INDEX > 1
          )
          AND NOT EXISTS (
            SELECT 1 FROM information_schema.PARTITIONS
            WHERE TABLE_SCHEMA = '${db}' AND TABLE_NAME = '${table}'
              AND CAST(TABLE_SCHEMA AS BINARY) = '${db}' AND CAST(TABLE_NAME AS BINARY) = '${table}'
              AND PARTITION_NAME IS NOT NULL
          )
        LIMIT 1
      `
        );
        const serverId = uuid.safeParse(eligibility.rows[0]?.server_id);
        if (!serverId.success) {
          throw mysqlServiceError(
            'Select an unpartitioned InnoDB table with a single BIGINT primary key.'
          );
        }
        const source = createHash('sha256')
          .update(JSON.stringify([serverId.data, db, table, keyColumn]))
          .digest('hex');
        if (saved.success && saved.data.source !== source) {
          throw mysqlServiceError(
            'The MySQL checkpoint belongs to a different server or table.'
          );
        }
        const previous = saved.success ? saved.data : null;
        const direction = previous ? 'ASC' : 'DESC';
        const limit = previous ? pageSize : 1;
        const where = previous?.lastId != null ? `WHERE ${key} > ${previous.lastId}` : '';
        const rows = z
          .array(z.object({ row_id: rowId }))
          .max(limit)
          .safeParse(
            (
              await query(
                `
          SELECT /*+ MAX_EXECUTION_TIME(5000) */ CAST(${key} AS CHAR) AS row_id
          FROM ${relation} AS watched FORCE INDEX (PRIMARY)
          ${where} ORDER BY ${key} ${direction} LIMIT ${limit}
        `
              )
            ).rows
          );
        if (!rows.success) throw mysqlServiceError('Invalid MySQL row key response.');

        if (!previous) {
          return {
            events: [],
            updatedState: { source, lastId: rows.data[0]?.row_id ?? null }
          };
        }
        let lastId = previous.lastId;
        const events = rows.data.map(({ row_id: id }) => {
          if (lastId != null && BigInt(id) <= BigInt(lastId)) {
            throw mysqlServiceError('MySQL returned row keys out of order.');
          }
          lastId = id;
          const eventId = `${source}:${id}`;
          return {
            payload: { ...selected.data, database: db, rowId: id, eventId },
            idempotencyKey: eventId
          };
        });
        return { events, updatedState: { source, lastId } };
      }, 7500);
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
  .eventAttributes(['database', 'table', 'rowId'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input: { eventId, ...output } }) => ({
    type: 'row.appended',
    id: eventId,
    output
  }))
  .build();
