import { parseWithServiceError, SlateTrigger, triggerGroup } from 'slates';
import { z } from 'zod';
import { flyIoServiceError } from '../lib/errors';
import { createClient } from '../lib/helpers';
import { spec } from '../spec';

const limit = 50;
const selectionSchema = z.object({
  appName: z
    .string()
    .regex(/^[a-z0-9][a-z0-9-]{0,62}$/)
    .describe('App name from List Apps.'),
  machineId: z
    .string()
    .regex(/^[a-z0-9]{1,64}$/)
    .describe('Machine ID from List Machines.')
});
const sourceEvent = z.object({
  eventId: z.string().min(1).max(128),
  type: z.string().min(1),
  status: z.string(),
  source: z.string(),
  timestamp: z.int().nonnegative()
});
const outputSchema = selectionSchema.extend({
  eventId: z.string(),
  status: z.string(),
  source: z.string(),
  timestamp: z.int().nonnegative().describe('Event time in Unix milliseconds.')
});
const eventSchema = outputSchema.extend({ kind: z.enum(['start', 'exit']) });
const stateSchema = selectionSchema.extend({
  activatedAt: z.int().nonnegative(),
  eventIds: z.array(z.string()).max(limit)
});
type MachineEvent = z.infer<typeof eventSchema>;
const eventId = (e: MachineEvent) => `${e.appName}:${e.machineId}:${e.eventId}`;

export let machineEvents = triggerGroup(spec, {
  key: 'machine_events',
  name: 'Fly Machine Events',
  description: 'Checks a selected Fly Machine for recent starts and exits.',
  selectionSchema,
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      if (!/^https:\/\/api\.machines\.dev\/?$/.test(ctx.config.baseUrl)) {
        throw flyIoServiceError('Machine events require the public Fly Machines API URL.');
      }
      const target = parseWithServiceError(
        selectionSchema,
        ctx.input.selection,
        'Choose a Fly app and Machine to watch.'
      );
      const previous = parseWithServiceError(
        stateSchema.nullable(),
        ctx.input.state,
        'Fly Machine event checkpoint is invalid.'
      );
      if (
        previous &&
        (previous.appName !== target.appName || previous.machineId !== target.machineId)
      ) {
        throw flyIoServiceError('The event checkpoint belongs to a different Fly Machine.');
      }

      const activatedAt = previous?.activatedAt ?? Date.now();
      const batch = parseWithServiceError(
        z.array(sourceEvent).max(limit),
        await createClient(ctx).listMachineEvents(target.appName, target.machineId, { limit }),
        'Fly.io returned invalid Machine events.'
      );
      const old = new Set(previous?.eventIds);
      const ids = new Set<string>();
      const events: { payload: MachineEvent; idempotencyKey: string }[] = [];
      let overlaps = false;
      for (const event of batch) {
        if (ids.has(event.eventId)) continue;
        const alreadySeen = old.has(event.eventId);
        overlaps ||= alreadySeen;
        if (previous || event.timestamp < activatedAt) ids.add(event.eventId);
        if (
          !previous ||
          alreadySeen ||
          event.timestamp < activatedAt ||
          !(event.type === 'exit' || (event.type === 'start' && event.status === 'started'))
        )
          continue;

        const { type, ...data } = event;
        const payload: MachineEvent = { ...target, ...data, kind: type };
        events.push({ payload, idempotencyKey: eventId(payload) });
      }
      if (previous && batch.length === limit && !overlaps) {
        ctx.warn({
          reason: 'fly_machine_event_window_saturated',
          message: 'Fly.io Machine history may have rolled over between checks.'
        });
      }
      return { events, updatedState: { ...target, activatedAt, eventIds: [...ids] } };
    }
  })
  .routingMatchers(async () => [{ endpoint: 'https://api.machines.dev' }])
  .build();

const machineTrigger = (
  kind: MachineEvent['kind'],
  key: string,
  name: string,
  description: string
) =>
  SlateTrigger.create(spec, { key, name, description })
    .triggerGroup(machineEvents)
    .input(eventSchema)
    .output(outputSchema)
    .eventAttributes(['appName', 'machineId', 'status', 'source'])
    .matches(payload => {
      const event = eventSchema.safeParse(payload);
      return (
        event.success &&
        event.data.kind === kind &&
        (kind !== 'start' || event.data.status === 'started')
      );
    })
    .map(async ({ input }) => {
      const { kind: eventKind, ...output } = input;
      return { type: `fly.machine.${eventKind}`, id: eventId(input), output };
    })
    .build();

export let machineStarted = machineTrigger(
  'start',
  'machine_started',
  'Fly Machine Started',
  'Triggers when Fly records a Machine start.'
);
export let machineExited = machineTrigger(
  'exit',
  'machine_exited',
  'Fly Machine Exited',
  'Triggers when Fly records a Machine process exit.'
);
