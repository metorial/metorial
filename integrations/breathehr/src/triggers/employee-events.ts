import { parseWithServiceError, SlateTrigger, triggerGroup } from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { fail, readAccount, readRows, requireId } from '../lib/response';
import { spec } from '../spec';

const pageSize = 100;
// The account allows 60 requests a minute, so larger directories continue on the next poll.
const pagesPerPoll = 20;
const timestamp = z.iso.datetime({ offset: true });
const employee = z.object({
  id: z.union([z.number().int().positive(), z.string().regex(/^[1-9]\d*$/)]),
  created_at: timestamp,
  updated_at: timestamp,
  status: z.string().nullish()
});
const output = z.object({
  accountId: z.string(),
  employeeId: z.string(),
  occurredAt: timestamp,
  status: z.string().nullish()
});
const eventSchema = output.extend({ kind: z.enum(['created', 'updated']), id: z.string() });
const checkpoint = z.object({
  version: z.literal(1),
  accountId: z.string(),
  environment: z.enum(['sandbox', 'production']),
  through: z.number().int().nonnegative(),
  scan: z
    .object({ page: z.number().int().positive(), until: z.number().int().nonnegative() })
    .optional()
});
const identity = async (client: Client, environment: string) => {
  const account = readAccount(await client.getAccount());
  return { accountId: requireId(account.uuid ?? account.id), environment };
};

export const employeeEvents = triggerGroup(spec, {
  key: 'employee_events',
  name: 'Employee Events',
  description: 'Detects employee records created or updated in Breathe HR.',
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const { environment } = ctx.config;
      const client = new Client({ token: ctx.auth.token, environment });
      const binding = await identity(client, environment);
      const saved =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              checkpoint,
              ctx.input.state,
              'The saved Breathe HR employee checkpoint is invalid.'
            );
      if (
        saved &&
        (saved.accountId !== binding.accountId || saved.environment !== environment)
      )
        return fail(
          'The saved Breathe HR checkpoint belongs to a different account or environment.'
        );
      const through = saved?.scan?.until ?? (saved ? Date.now() - 60_000 : Date.now());
      if (saved && through <= saved.through) return { events: [] };
      const firstPage = saved?.scan?.page ?? 1;
      let nextPage: number | undefined;
      const seen = new Set<string>();
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      let total: number | undefined;
      for (let page = firstPage; ; page++) {
        const result = await client.list('employees', { page, per_page: pageSize });
        const pagination = result.pagination;
        if (
          pagination?.total === undefined ||
          pagination.page !== page ||
          pagination.perPage !== pageSize
        )
          return fail('Breathe HR returned incomplete employee pagination.');
        total ??= pagination.total;
        // Deletions can leave the saved page past the end of the directory.
        if (page > 1 && (page - 1) * pageSize >= total) break;
        const rows = readRows(result, 'employees');
        const expected = Math.min(pageSize, total - (page - 1) * pageSize);
        const hasNext = page * pageSize < total;
        if (
          pagination.total !== total ||
          rows.length !== expected ||
          pagination.nextPage !== (hasNext ? page + 1 : undefined)
        )
          return fail(
            'Breathe HR employee pagination changed during polling. The window will be retried.'
          );
        for (const raw of rows) {
          const value = parseWithServiceError(
            employee,
            raw,
            'Breathe HR returned an invalid employee timestamp or ID.'
          );
          const employeeId = String(value.id);
          if (seen.has(employeeId))
            return fail('Breathe HR returned an employee twice while paging.');
          seen.add(employeeId);
          const created = Date.parse(value.created_at);
          const updated = Date.parse(value.updated_at);
          if (!Number.isFinite(created) || !Number.isFinite(updated))
            return fail('Breathe HR returned an invalid employee timestamp.');
          if (!saved) continue;
          for (const [kind, stamp] of [
            ['created', created],
            ['updated', updated]
          ] as const) {
            if (
              stamp <= saved.through ||
              stamp > through ||
              (kind === 'updated' && updated === created)
            )
              continue;
            const occurredAt = new Date(stamp).toISOString();
            const id = JSON.stringify([
              binding.accountId,
              environment,
              employeeId,
              kind,
              occurredAt
            ]);
            events.push({
              payload: {
                accountId: binding.accountId,
                employeeId,
                status: value.status,
                occurredAt,
                kind,
                id
              },
              idempotencyKey: id
            });
          }
        }
        if (!hasNext) break;
        if (page - firstPage + 1 === pagesPerPoll) {
          // The first poll only records its start time.
          if (saved) nextPage = page;
          break;
        }
      }
      return {
        events,
        updatedState:
          saved && nextPage
            ? {
                version: 1,
                ...binding,
                through: saved.through,
                scan: { page: nextPage, until: through }
              }
            : { version: 1, ...binding, through }
      };
    }
  })
  .routingMatchers(async ctx => [
    await identity(
      new Client({ token: ctx.auth.token, environment: ctx.config.environment }),
      ctx.config.environment
    )
  ])
  .build();

export const employeeTriggers = (
  [
    ['created', 'employee_created', 'Employee Created'],
    ['updated', 'employee_updated', 'Employee Updated']
  ] as const
).map(([kind, key, name]) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(employeeEvents)
    .input(eventSchema)
    .output(output)
    .eventAttributes(['accountId', 'employeeId', 'status'])
    .matches(payload => {
      const parsed = eventSchema.safeParse(payload);
      return parsed.success && parsed.data.kind === kind;
    })
    .map(async ({ input: { id, kind, ...value } }) => ({
      id,
      type: `employee.${kind}`,
      output: value
    }))
    .build()
);
