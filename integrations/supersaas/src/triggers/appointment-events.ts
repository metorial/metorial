import {
  createApiServiceError,
  pruneSeenEntries,
  SlateTrigger,
  seenEntryKey,
  seenEntrySchema,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const second = 1000;
const pageSize = 100;
const pageBudget = 8;
const maxWindow = 3_600_000;
const seenLimit = pageSize * pageBudget;
const idSchema = z.string().regex(/^[1-9]\d{0,19}$/);
const apiIdSchema = z.union([
  idSchema,
  z.number().int().positive().max(Number.MAX_SAFE_INTEGER)
]);
const selectionSchema = z.object({
  scheduleId: idSchema.describe('Schedule ID returned by list_schedules.')
});
const checkpointTime = z
  .number()
  .int()
  .min(second)
  .max(8_640_000_000_000_000)
  .refine(time => time % second === 0);
const baseStateSchema = z.object({
  version: z.literal(1),
  accountName: z.string(),
  scheduleId: idSchema,
  nextFrom: checkpointTime,
  retryUntil: checkpointTime.optional()
});
const retryWindowIsValid = ({
  nextFrom,
  retryUntil
}: Pick<z.infer<typeof baseStateSchema>, 'nextFrom' | 'retryUntil'>) =>
  retryUntil === undefined || (retryUntil > nextFrom && retryUntil <= nextFrom + maxWindow);
const legacyStateSchema = baseStateSchema.refine(retryWindowIsValid);
const stateSchema = baseStateSchema
  .extend({
    version: z.literal(2),
    previousFrom: checkpointTime.optional(),
    seen: z.array(seenEntrySchema).max(seenLimit)
  })
  .refine(
    ({ previousFrom, nextFrom, retryUntil }) =>
      (previousFrom === undefined ||
        (previousFrom < nextFrom && previousFrom >= nextFrom - maxWindow)) &&
      retryWindowIsValid({ nextFrom, retryUntil })
  );

const utcTimestamp = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/)
  .refine(value => {
    const time = Date.parse(`${value.replace(' ', 'T')}Z`);
    return Number.isFinite(time) && formatTime(time) === value;
  });
const formatTime = (time: number) =>
  new Date(time).toISOString().slice(0, 19).replace('T', ' ');
const appointmentSchema = z.looseObject({
  id: apiIdSchema,
  updated_on: utcTimestamp,
  created_on: utcTimestamp.optional(),
  deleted: z.boolean().optional()
});
const eventSchema = z.object({
  kind: z.literal('appointment.changed'),
  scheduleId: idSchema,
  appointment: appointmentSchema
});
const outputSchema = z.object({
  scheduleId: idSchema,
  appointmentId: idSchema,
  changedAt: z.iso.datetime(),
  deleted: z.boolean(),
  appointment: appointmentSchema
});

const eventId = ({ scheduleId, appointment }: z.infer<typeof eventSchema>) =>
  JSON.stringify([
    scheduleId,
    String(appointment.id),
    appointment.updated_on,
    appointment.deleted === true
  ]);
const pollError = (reason: string, message: string) =>
  createApiServiceError(message, { reason: `supersaas_poll_${reason}` });

const readWindow = async (client: Client, scheduleId: string, from: number, until: number) => {
  const found: { payload: z.infer<typeof eventSchema>; idempotencyKey: string; at: number }[] =
    [];
  const observed = new Set<string>();
  for (let page = 0; page < pageBudget; page++) {
    const result = await client.getRecentChanges(scheduleId, {
      // SuperSaaS documents strict bounds, to the nearest second.
      from: formatTime(from - second),
      to: formatTime(until),
      limit: pageSize,
      offset: page * pageSize
    });
    const rows = z.array(appointmentSchema).max(pageSize).safeParse(result);
    if (!rows.success)
      throw pollError(
        'invalid_response',
        'SuperSaaS returned an invalid appointment change page.'
      );
    for (const appointment of rows.data) {
      const at = Date.parse(`${appointment.updated_on.replace(' ', 'T')}Z`);
      const id = String(appointment.id);
      if (at === from - second || at === until) continue;
      if (at < from || at >= until || observed.has(id))
        throw pollError(
          'inconsistent_page',
          'SuperSaaS returned duplicate or out-of-window appointment changes. The checkpoint was not advanced.'
        );
      observed.add(id);
      const payload = { kind: 'appointment.changed' as const, scheduleId, appointment };
      found.push({ payload, idempotencyKey: eventId(payload), at });
    }
    if (rows.data.length < pageSize) return found;
  }
  return null;
};

export const appointmentEvents = triggerGroup(spec, {
  key: 'appointment_events',
  name: 'Appointment Events',
  description: 'Watch recent appointment changes on a selected SuperSaaS schedule.',
  selectionSchema,
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const selected = selectionSchema.safeParse(ctx.input.selection);
      if (!selected.success)
        throw pollError(
          'invalid_selection',
          'Select a SuperSaaS schedule using an ID from list_schedules.'
        );
      const { scheduleId } = selected.data;
      const { accountName } = ctx.auth;
      const client = new Client(ctx.auth);
      const now = Math.floor(Date.now() / second) * second;
      if (ctx.input.state === null) {
        const schedules = await client.listSchedules();
        if (
          !Array.isArray(schedules) ||
          !schedules.some(schedule => {
            const id = apiIdSchema.safeParse(schedule?.id ?? schedule?.[0]);
            return id.success && String(id.data) === scheduleId;
          })
        )
          throw pollError(
            'schedule_not_found',
            'The selected schedule is not visible to this SuperSaaS account.'
          );
        return {
          events: [],
          updatedState: { version: 2, accountName, scheduleId, nextFrom: now, seen: [] }
        };
      }

      const saved = stateSchema.safeParse(ctx.input.state);
      const legacy = legacyStateSchema.safeParse(ctx.input.state);
      const state = saved.success
        ? saved.data
        : legacy.success
          ? { ...legacy.data, version: 2 as const, previousFrom: undefined, seen: [] }
          : null;
      if (!state || state.accountName !== accountName || state.scheduleId !== scheduleId)
        throw pollError(
          'invalid_checkpoint',
          'The appointment checkpoint does not match the selected schedule and account.'
        );
      const from = state.nextFrom;
      // Allow recently changed records to become visible and keep catch-up requests bounded.
      const until = Math.min(now - 60 * second, state.retryUntil ?? from + maxWindow);
      if (until <= from) return { events: [] };
      const forward = await readWindow(client, scheduleId, from, until);
      if (forward === null) {
        const halfWindow = Math.floor((until - from) / (2 * second)) * second;
        if (halfWindow < second)
          throw pollError(
            'window_limit',
            'Too many changes share one second on this SuperSaaS schedule. The checkpoint was not advanced.'
          );
        // Do not commit partial pages. Retry a smaller forward window next poll.
        return { events: [], updatedState: { ...state, retryUntil: from + halfWindow } };
      }

      // Reread exactly the preceding completed window. A row can move behind
      // the offset during the first scan without producing any duplicate rows.
      const repair =
        state.previousFrom === undefined
          ? []
          : await readWindow(client, scheduleId, state.previousFrom, from);
      if (repair === null)
        throw pollError(
          'overlap_limit',
          'The preceding SuperSaaS window grew beyond the reread limit. The checkpoint was not advanced.'
        );
      const remembered = new Set(state.seen.map(entry => entry.key));
      const events = [...repair, ...forward]
        .filter(event => !remembered.has(seenEntryKey(event.idempotencyKey)))
        .map(({ payload, idempotencyKey }) => ({ payload, idempotencyKey }));
      const seen = pruneSeenEntries(
        forward.map(event => ({ key: seenEntryKey(event.idempotencyKey), at: event.at })),
        { cutoff: from, maxEntries: seenLimit }
      );
      return {
        events,
        updatedState: {
          version: 2,
          accountName,
          scheduleId,
          nextFrom: until,
          previousFrom: from,
          seen
        }
      };
    }
  })
  .routingMatchers(async ({ auth }) => [{ accountName: auth.accountName }])
  .build();

export const appointmentChanged = SlateTrigger.create(spec, {
  key: 'appointment_changed',
  name: 'Appointment Changed',
  description: 'Receive the latest change observed for an appointment, including deletion.'
})
  .triggerGroup(appointmentEvents)
  .input(eventSchema)
  .output(outputSchema)
  .eventAttributes(['scheduleId', 'appointmentId', 'deleted'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: input.kind,
    id: eventId(input),
    output: {
      scheduleId: input.scheduleId,
      appointmentId: String(input.appointment.id),
      changedAt: `${input.appointment.updated_on.replace(' ', 'T')}Z`,
      deleted: input.appointment.deleted === true,
      appointment: input.appointment
    }
  }))
  .build();
