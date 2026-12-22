import { createHash } from 'node:crypto';
import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import {
  Client,
  maxScheduleRuns,
  runIdSchema,
  scheduledForSchema,
  scheduleIdSchema,
  scheduleRunCountsSchema,
  scheduleRunCreditsSchema
} from '../lib/client';
import { spec } from '../spec';

const selectionSchema = z.object({
  scheduleId: scheduleIdSchema.describe('Existing verification schedule to watch.')
});
const skippedStatus = z.enum(['skipped_credits', 'skipped_previous_running']);
const terminalStatus = z.enum(['completed', 'failed', ...skippedStatus.options]);
const eventSchema = selectionSchema.extend({
  runId: runIdSchema,
  status: terminalStatus,
  listId: z.number().int().positive().nullable(),
  scheduledFor: scheduledForSchema,
  counts: scheduleRunCountsSchema.nullable(),
  credits: scheduleRunCreditsSchema
});
const outputSchema = eventSchema.extend({ eventId: z.string() });
const checkpointLimit = maxScheduleRuns * 4;
const checkpointSchema = selectionSchema.extend({
  seenRunIds: z.array(runIdSchema).max(checkpointLimit)
});
const scope = (token: string) => ({
  credentialId: createHash('sha256')
    .update(`emaillistverify-schedule-polls:${token}`)
    .digest('hex')
});
const eventId = (scheduleId: number, runId: number) => `schedule:${scheduleId}:run:${runId}`;

export const scheduledVerifications = triggerGroup(spec, {
  key: 'scheduled_verifications',
  name: 'Scheduled Verifications',
  description:
    'Watch completed, skipped and failed runs of an existing EmailListVerify schedule.',
  selectionSchema,
  eventSchema
})
  .selectionOptions({
    scheduleId: {
      list: async ctx => {
        parseWithServiceError(
          z.null(),
          ctx.input.pageToken,
          'EmailListVerify schedule discovery does not use a page token.'
        );
        const schedules = await new Client(ctx.auth).listSchedules();
        const query = ctx.input.query?.trim().toLowerCase();
        return {
          options: [...new Map(schedules.map(schedule => [schedule.id, schedule])).values()]
            .filter(
              schedule =>
                !query ||
                schedule.name.toLowerCase().includes(query) ||
                String(schedule.id).includes(query)
            )
            .map(schedule => ({
              value: schedule.id,
              label: schedule.name || `Schedule ${schedule.id}`
            })),
          nextPageToken: null
        };
      }
    }
  })
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const { scheduleId } = parseWithServiceError(
        selectionSchema,
        ctx.input.selection,
        'Choose an existing EmailListVerify schedule.'
      );
      const state =
        ctx.input.state === null
          ? null
          : parseWithServiceError(
              checkpointSchema,
              ctx.input.state,
              'Invalid EmailListVerify schedule checkpoint.'
            );
      if (state && state.scheduleId !== scheduleId)
        throw createApiServiceError(
          'The checkpoint does not match this EmailListVerify schedule.'
        );

      const seenRunIds = new Set(state?.seenRunIds);
      const runs = await new Client(ctx.auth).listScheduleRuns(scheduleId);
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];

      // The provider exposes only the newest 20 runs, newest first. Process the
      // whole snapshot oldest first and retain only terminal runs in the checkpoint.
      for (const run of [...runs].reverse()) {
        const status = terminalStatus.safeParse(run.status);
        if (!status.success || seenRunIds.has(run.id)) continue;
        const payload = {
          scheduleId,
          runId: run.id,
          status: status.data,
          listId: run.listId,
          scheduledFor: run.scheduledFor,
          counts: run.counts,
          credits: run.credits
        };
        events.push({ payload, idempotencyKey: eventId(scheduleId, run.id) });
        seenRunIds.add(run.id);
      }
      if (state && !events.length) return { events };
      return {
        // The first check records finished runs without reporting history.
        events: state ? events : [],
        updatedState: {
          scheduleId,
          seenRunIds: [...seenRunIds].slice(-checkpointLimit)
        }
      };
    }
  })
  .routingMatchers(async ctx => [scope(ctx.auth.token)])
  .build();

function runTrigger(
  schema: z.ZodType<z.infer<typeof eventSchema>>,
  outcome: 'completed' | 'skipped' | 'failed',
  name: string
) {
  return SlateTrigger.create(spec, { key: `scheduled_verification_${outcome}`, name })
    .triggerGroup(scheduledVerifications)
    .input(schema)
    .output(outputSchema)
    .eventAttributes(['scheduleId', 'runId', 'listId', 'status'])
    .matches(payload => schema.safeParse(payload).success)
    .map(async ({ input }) => {
      const id = eventId(input.scheduleId, input.runId);
      return {
        type: `scheduled_verification.${outcome}`,
        id,
        output: { ...input, eventId: id }
      };
    })
    .build();
}

export const scheduleCompleted = runTrigger(
  eventSchema.extend({ status: z.literal('completed') }),
  'completed',
  'Scheduled Verification Completed'
);
export const scheduleSkipped = runTrigger(
  eventSchema.extend({ status: skippedStatus }),
  'skipped',
  'Scheduled Verification Skipped'
);
export const scheduleFailed = runTrigger(
  eventSchema.extend({ status: z.literal('failed') }),
  'failed',
  'Scheduled Verification Failed'
);
