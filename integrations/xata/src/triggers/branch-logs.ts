import { createHash } from 'node:crypto';
import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { XataPlatformClient } from '../lib/platform';
import { spec } from '../spec';

const resourceId = z
  .string()
  .regex(/^[a-zA-Z0-9_~:-]+$/)
  .max(256);
const selection = z.object({
  organizationId: resourceId.describe('Organization ID from List Organizations.'),
  projectId: resourceId.describe('Project ID from List Projects.'),
  branchId: resourceId.describe('Branch ID from List Project Branches.')
});
const state = z.object({
  scope: z.string(),
  from: z.number().int().nonnegative(),
  pending: z
    .object({
      through: z.number().int().positive(),
      cursors: z.array(z.string().min(1)).min(1).max(1000)
    })
    .optional()
});
const output = selection.extend({
  instanceId: z.string().min(1),
  timestamp: z.iso.datetime({ offset: true }),
  process: z.string().nullable(),
  level: z.literal('error'),
  message: z.string()
});
const eventSchema = output.extend({ eventId: z.string().min(1) });
const day = 86_400_000;
const matcher = (token: string) => ({
  credentialId: createHash('sha256').update(token).digest('hex')
});
const pollError = (message: string) =>
  createApiServiceError(message, { reason: 'xata_branch_log_poll_invalid' });

// https://xata.io/docs/platform/logs
export const branchLogs = triggerGroup(spec, {
  key: 'branch_logs',
  name: 'Branch Logs',
  description: 'Watch for PostgreSQL error logs on a selected Xata branch.',
  selectionSchema: selection,
  eventSchema
})
  .routingMatchers(async ({ auth }) => [matcher(auth.token)])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const { auth, input } = ctx;
      const selected = parseWithServiceError(
        selection,
        input.selection,
        'Select a Xata branch.'
      );
      const scope = JSON.stringify([
        selected.organizationId,
        selected.projectId,
        selected.branchId
      ]);
      const now = Date.now();
      const client = new XataPlatformClient(auth);
      if (input.state == null) {
        // Check the branch and logs:read permission before saving a starting point.
        await client.listBranchErrorLogs(selected, {
          start: new Date(now - 1000).toISOString(),
          end: new Date(now).toISOString()
        });
        return { events: [], updatedState: { scope, from: now } };
      }
      const saved = parseWithServiceError(
        state,
        input.state,
        'Invalid Xata branch log checkpoint.'
      );
      if (saved.scope !== scope)
        throw pollError('The checkpoint is for a different Xata branch.');
      const laggedNow = now - 120_000;
      const retainedFrom = now - 30 * day;
      if (saved.from < retainedFrom)
        ctx.warn({
          message: 'Some Xata logs have aged out of the 30-day retention window.',
          reason: 'xata_branch_logs_retention_exceeded'
        });
      const pending = saved.from >= retainedFrom ? saved.pending : undefined;
      const from = Math.max(saved.from, retainedFrom);
      const through = pending?.through ?? Math.min(from + day, laggedNow);
      if (pending && through <= from) throw pollError('Invalid Xata branch log window.');
      if (through <= from) return { events: [] };
      const cursors = [...(pending?.cursors ?? [])];
      const events = new Map<
        string,
        { payload: z.infer<typeof eventSchema>; idempotencyKey: string }
      >();
      const start = new Date(from).toISOString();
      const end = new Date(through).toISOString();
      for (let page = 0; page < 5; page++) {
        const result = await client.listBranchErrorLogs(selected, {
          start,
          end,
          cursor: cursors.at(-1)
        });
        for (const row of result.logs) {
          const time = Date.parse(row.timestamp);
          if (row.level !== 'error' || time < from || time >= through) continue;
          const { instanceID, level, timestamp, message } = row;
          const process = row.process ?? null;
          const eventId = createHash('sha256')
            .update(JSON.stringify([scope, instanceID, time, process, message]))
            .digest('hex');
          events.set(eventId, {
            payload: {
              ...selected,
              eventId,
              instanceId: instanceID,
              level,
              timestamp,
              process,
              message
            },
            idempotencyKey: eventId
          });
        }
        if (result.nextCursor === null)
          return { events: [...events.values()], updatedState: { scope, from: through } };
        if (cursors.includes(result.nextCursor) || cursors.length >= 1000)
          throw pollError(
            'Xata repeated a branch log cursor or exceeded the window page limit.'
          );
        cursors.push(result.nextCursor);
      }
      return {
        events: [...events.values()],
        updatedState: { scope, from, pending: { through, cursors } }
      };
    }
  })
  .build();

export const branchLogError = SlateTrigger.create(spec, {
  key: 'branch_log_error',
  name: 'Branch Log Error'
})
  .triggerGroup(branchLogs)
  .input(eventSchema)
  .output(output)
  .eventAttributes(['branchId', 'instanceId', 'process'])
  .matches(value => eventSchema.safeParse(value).success)
  .map(async ({ input: { eventId, ...output } }) => ({
    id: eventId,
    type: 'branch.log.error',
    output
  }))
  .build();
