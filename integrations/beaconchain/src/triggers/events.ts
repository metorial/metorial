import {
  getUpstreamErrorStatus,
  parseWithServiceError,
  SlateTrigger,
  seenEntryKey,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { BeaconchainClient } from '../lib/client';
import { spec } from '../spec';

const pageLimit = 50;
const selectionSchema = z.object({
  dashboardId: z
    .string()
    .regex(/^\d+$/)
    .describe('ID of the validator dashboard to watch, as shown in the dashboard URL.')
});
const eventSchema = z.object({
  change: z.enum(['status', 'online']),
  dashboardId: z.string(),
  publicKey: z.string(),
  validatorIndex: z.number().nullable(),
  status: z.string(),
  previousStatus: z.string(),
  slashed: z.boolean(),
  online: z.boolean().nullable(),
  previousOnline: z.boolean().nullable()
});
const pageSchema = z.object({
  data: z.array(
    z.object({
      validator: z.object({ public_key: z.string().min(1), index: z.number().nullish() }),
      status: z.string(),
      slashed: z.boolean().nullish(),
      online: z.boolean().nullish()
    })
  ),
  paging: z.object({ next_cursor: z.string().nullish() }).nullish()
});
const stateSchema = z.object({
  identity: z.string(),
  cursor: z.string().optional(),
  validators: z.record(
    z.string(),
    z.tuple([z.string(), z.boolean(), z.boolean().nullable(), z.number()])
  )
});

export let validatorEvents = triggerGroup(spec, {
  key: 'validator_events',
  name: 'Validator Events',
  eventSchema,
  selectionSchema
})
  .routingMatchers(async ctx => [{ account: seenEntryKey(ctx.auth.token) }])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      let { dashboardId } = parseWithServiceError(
        selectionSchema,
        ctx.input.selection ?? {},
        'Select the numeric ID of a Beaconcha.in validator dashboard.'
      );
      let chain = ctx.config.chain;
      let identity = `${chain}:${dashboardId}:${seenEntryKey(ctx.auth.token)}`;
      let saved =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'The saved Beaconcha.in validator checkpoint is invalid.'
            );
      let state = saved?.identity === identity ? saved : null;
      let client = new BeaconchainClient({ token: ctx.auth.token, chain });
      let rows: z.infer<typeof pageSchema>['data'] = [];
      // A large dashboard is read over several checks, resuming from the saved cursor.
      let cursor = state?.cursor;
      for (let page = 0; page < pageLimit; page++) {
        let raw: unknown;
        try {
          raw = await client.getValidatorOverview(
            { dashboardId: Number(dashboardId) },
            { pageSize: 10, cursor }
          );
        } catch (error) {
          if (page === 0 || getUpstreamErrorStatus(error) !== 429) throw error;
          break;
        }
        let response = parseWithServiceError(
          pageSchema,
          raw,
          'Beaconcha.in returned an invalid validator page.'
        );
        rows.push(...response.data);
        cursor = response.paging?.next_cursor || undefined;
        if (!cursor) break;
      }
      let events: { idempotencyKey: string; payload: z.infer<typeof eventSchema> }[] = [];
      let validators: z.infer<typeof stateSchema>['validators'] = { ...state?.validators };
      for (let row of rows) {
        let key = row.validator.public_key;
        let previous = state?.validators[key];
        let slashed = row.slashed ?? previous?.[1] ?? false;
        let online = row.online ?? previous?.[2] ?? null;
        let changes = previous?.[3] ?? 0;
        if (previous) {
          let [previousStatus, previousSlashed, previousOnline] = previous;
          let changed: ('status' | 'online')[] = [];
          if (row.status !== previousStatus || slashed !== previousSlashed)
            changed.push('status');
          if (previousOnline !== null && online !== previousOnline) changed.push('online');
          if (changed.length) changes++;
          for (let change of changed)
            events.push({
              idempotencyKey: `${identity}:${key}:${change}:${changes}`,
              payload: {
                change,
                dashboardId,
                publicKey: key,
                validatorIndex: row.validator.index ?? null,
                status: row.status,
                previousStatus,
                slashed,
                online,
                previousOnline
              }
            });
        }
        validators[key] = [row.status, slashed, online, changes];
      }
      return {
        events,
        updatedState: { identity, validators, ...(cursor ? { cursor } : {}) }
      };
    }
  })
  .build();

let validatorTrigger = (
  key: string,
  name: string,
  description: string,
  change: 'status' | 'online'
) =>
  SlateTrigger.create(spec, { key, name, description })
    .triggerGroup(validatorEvents)
    .input(eventSchema)
    .output(eventSchema)
    .eventAttributes(['dashboardId', 'publicKey', 'status'])
    .matches(payload => {
      let parsed = eventSchema.safeParse(payload);
      return parsed.success && parsed.data.change === change;
    })
    .map(async ({ input }) => ({
      type: `validator.${change}_changed`,
      id: `${input.publicKey}:${input.status}:${input.online}`,
      output: input
    }))
    .build();

export let validatorStatusChanged = validatorTrigger(
  'validator_status_changed',
  'Validator Status Changed',
  'A validator on the dashboard changes lifecycle status or is slashed.',
  'status'
);

export let validatorOnlineChanged = validatorTrigger(
  'validator_online_changed',
  'Validator Online State Changed',
  'A validator on the dashboard goes offline or comes back online.',
  'online'
);
