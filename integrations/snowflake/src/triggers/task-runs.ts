import {
  buildApiServiceError,
  createApiServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { SnowflakeClient } from '../lib/client';
import { spec } from '../spec';

const hour = 3_600_000;
const pageSize = 100;
const maxPartitions = 4;
const identifier = z.string().regex(/^[A-Za-z_][A-Za-z0-9_$]{0,254}$/);
const selectionSchema = z.object({
  database: identifier.describe('Database of the task. Use its unquoted name.'),
  schema: identifier.describe('Schema of the task. Use its unquoted name.'),
  task: identifier.describe('Task name as listed by Manage Task. Use its unquoted name.')
});
const queryId = z.guid();
const status = z.enum(['SUCCEEDED', 'FAILED', 'FAILED_AND_AUTO_SUSPENDED', 'CANCELLED']);
const nanos = z.string().regex(/^[1-9][0-9]{0,18}$/);
const millis = z.number().int().min(0).max(8_640_000_000_000_000);
const sourceSchema = selectionSchema.extend({
  accountIdentifier: z.string()
});
const outputSchema = sourceSchema.extend({
  queryId,
  status,
  completedAt: z.iso.datetime(),
  errorCode: z.string().max(64).nullable()
});
const eventSchema = outputSchema.extend({ type: z.literal('task.run_finished') });
const stateSchema = z.object({
  source: sourceSchema,
  fromMs: millis,
  page: z.object({ untilMs: millis, completedNs: nanos, queryId }).nullable()
});
const rowSchema = z.tuple([nanos, queryId, status, outputSchema.shape.errorCode]);
const resultMetadata = z.object({
  numRows: z.number().int().min(0).max(pageSize),
  partitionInfo: z
    .array(z.object({ rowCount: z.number().int().min(0).max(pageSize) }))
    .max(maxPartitions)
});

const fail = (message: string) =>
  createApiServiceError(message, { reason: 'snowflake_task_runs' });
const accountName = (account: string) =>
  account
    .trim()
    .replace(/\.snowflakecomputing\.com$/i, '')
    .toLowerCase();
const eventId = (event: z.infer<typeof outputSchema>) =>
  `${event.accountIdentifier}:${event.queryId}`;
const epochNanos = (ms: number) => BigInt(ms) * 1_000_000n;
const toISOString = (ns: bigint) =>
  new Date(Number(ns / 1_000_000n))
    .toISOString()
    .replace(/\.\d{3}Z$/, `.${String(ns % 1_000_000_000n).padStart(9, '0')}Z`);

export const taskRuns = triggerGroup(spec, {
  key: 'task_runs',
  name: 'Task Runs',
  description: 'Watch completed runs of one Snowflake task using Account Usage task history.',
  selectionSchema,
  eventSchema
})
  .routingMatchers(async ctx => [
    { accountIdentifier: accountName(ctx.config.accountIdentifier) }
  ])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      // Snowflake limits these tokens to one hour, less than the history delay below.
      if (ctx.auth.tokenType === 'KEYPAIR_JWT')
        throw fail(
          'Task run events do not work with a key pair JWT, which expires within an hour. Connect with a programmatic access token or OAuth.'
        );
      const selected = selectionSchema.safeParse(ctx.input.selection);
      if (!selected.success)
        throw fail('Specify the unquoted database, schema and task names.');
      const source = {
        accountIdentifier: accountName(ctx.config.accountIdentifier),
        database: selected.data.database.toUpperCase(),
        schema: selected.data.schema.toUpperCase(),
        task: selected.data.task.toUpperCase()
      };
      const saved = stateSchema.safeParse(ctx.input.state);
      if (ctx.input.state != null && !saved.success)
        throw fail('Invalid task history checkpoint.');
      const now = Date.now();
      if (
        !saved.success ||
        Object.entries(source).some(
          ([key, value]) => saved.data.source[key as keyof typeof source] !== value
        )
      ) {
        return { events: [], updatedState: { source, fromMs: now, page: null } };
      }

      const { fromMs, page } = saved.data;
      if (fromMs < now - 365 * 24 * hour) {
        throw fail(
          'The task history checkpoint is older than Snowflake retention. Enable the trigger again to start from now.'
        );
      }
      // The view can lag by 45 minutes. Keep a little more time before advancing past any run.
      const horizon = now - hour;
      const untilMs = page?.untilMs ?? Math.min(horizon, fromMs + hour);
      if (
        page &&
        (untilMs <= fromMs ||
          untilMs > fromMs + hour ||
          BigInt(page.completedNs) < epochNanos(fromMs) ||
          BigInt(page.completedNs) >= epochNanos(untilMs))
      ) {
        throw fail('Invalid task history page checkpoint.');
      }
      if (untilMs <= fromMs || untilMs > horizon) return { events: [] };

      const client = new SnowflakeClient({
        accountIdentifier: source.accountIdentifier,
        token: ctx.auth.token,
        tokenType: ctx.auth.tokenType
      });
      const request = async <T>(run: () => Promise<T>) => {
        try {
          return await run();
        } catch (error) {
          throw buildApiServiceError(error, {
            providerLabel: 'Snowflake',
            operation: 'read task run history',
            reason: 'snowflake_task_runs_read_failed'
          });
        }
      };
      const text = (value: string) => ({ type: 'TEXT', value });
      const integer = (value: string | number) => ({ type: 'FIXED', value: String(value) });
      let result = await request(() =>
        client.executeStatement({
          statement: `
          SELECT DATE_PART(EPOCH_NANOSECOND, COMPLETED_TIME)::VARCHAR, QUERY_ID, STATE, ERROR_CODE
          FROM SNOWFLAKE.ACCOUNT_USAGE.TASK_HISTORY
          WHERE DATABASE_NAME = ? AND SCHEMA_NAME = ? AND NAME = ?
            AND COMPLETED_TIME >= TO_TIMESTAMP_LTZ(?::NUMBER, 3)
            AND COMPLETED_TIME < TO_TIMESTAMP_LTZ(?::NUMBER, 3)
            AND QUERY_ID IS NOT NULL
            AND STATE IN ('SUCCEEDED', 'FAILED', 'FAILED_AND_AUTO_SUSPENDED', 'CANCELLED')
            ${
              page
                ? `AND (COMPLETED_TIME > TO_TIMESTAMP_LTZ(?::NUMBER, 9)
              OR (COMPLETED_TIME = TO_TIMESTAMP_LTZ(?::NUMBER, 9) AND QUERY_ID > ?))`
                : ''
            }
          ORDER BY COMPLETED_TIME, QUERY_ID
          LIMIT ${pageSize}`,
          warehouse: ctx.config.warehouse,
          role: ctx.config.role,
          timeout: 20,
          bindings: {
            '1': text(source.database),
            '2': text(source.schema),
            '3': text(source.task),
            '4': integer(fromMs),
            '5': integer(untilMs),
            ...(page
              ? {
                  '6': integer(page.completedNs),
                  '7': integer(page.completedNs),
                  '8': text(page.queryId)
                }
              : {})
          }
        })
      );
      // Even synchronous submissions can return a query status. Check it once;
      // don't commit progress or spin waiting if it is still running.
      if (result.code === '090001' && !result.resultSetMetaData) {
        result = await request(() => client.getStatementStatus(result.statementHandle));
      }
      const metadata = resultMetadata.safeParse(result.resultSetMetaData);
      if (!metadata.success) {
        throw fail('Snowflake did not return a complete, bounded task history result.');
      }
      const { numRows, partitionInfo } = metadata.data;
      if (partitionInfo.reduce((sum, part) => sum + part.rowCount, 0) !== numRows) {
        throw fail('Snowflake returned inconsistent task history partition counts.');
      }
      let cursor = page;
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      for (const [part, { rowCount }] of partitionInfo.entries()) {
        const data =
          part === 0
            ? result.data
            : (await request(() => client.getStatementStatus(result.statementHandle, part)))
                .data;
        const rows = z.array(rowSchema).length(rowCount).safeParse(data);
        if (!rows.success)
          throw fail('Snowflake returned an incomplete or invalid task history partition.');
        for (const [completedNs, id, status, errorCode] of rows.data) {
          const ns = BigInt(completedNs);
          if (
            ns < epochNanos(fromMs) ||
            ns >= epochNanos(untilMs) ||
            (cursor &&
              (ns < BigInt(cursor.completedNs) ||
                (ns === BigInt(cursor.completedNs) && id <= cursor.queryId)))
          ) {
            throw fail('Snowflake returned task runs outside the ordered checkpoint window.');
          }
          cursor = { untilMs, completedNs, queryId: id };
          const payload = {
            type: 'task.run_finished' as const,
            ...source,
            queryId: id,
            status,
            completedAt: toISOString(ns),
            errorCode
          };
          events.push({ payload, idempotencyKey: eventId(payload) });
        }
      }
      const updatedState =
        numRows === pageSize
          ? { source, fromMs, page: cursor }
          : { source, fromMs: untilMs, page: null };
      return { events, updatedState };
    }
  })
  .build();

export const taskRunFinished = SlateTrigger.create(spec, {
  key: 'task_run_finished',
  name: 'Task Run Finished',
  description:
    'Fires when an executed run of the selected task succeeds, fails, or is canceled.'
})
  .triggerGroup(taskRuns)
  .input(eventSchema)
  .output(outputSchema)
  .eventAttributes(['database', 'schema', 'task', 'status', 'queryId'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input: { type, ...output } }) => ({ type, id: eventId(output), output }))
  .build();
