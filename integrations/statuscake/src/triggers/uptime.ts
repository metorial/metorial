import { createHash } from 'node:crypto';
import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const checkId = z.string().regex(/^\d+$/);
const status = z.enum(['up', 'down']);
const checkIdentity = z.object({ id: checkId, name: z.string() });
const checkSchema = z.discriminatedUnion('paused', [
  checkIdentity.extend({ paused: z.literal(false), status }),
  checkIdentity.extend({ paused: z.literal(true) })
]);
const time = z.number().int().nonnegative();
const stateSchema = z.object({
  account: z.string(),
  observedAt: time,
  checks: z.record(checkId, status)
});
const eventSchema = z.object({
  checkId,
  checkName: z.string(),
  status,
  previousStatus: status,
  previouslyObservedAt: time,
  observedAt: time
});
const account = (token: string) => createHash('sha256').update(token).digest('hex');
const id = (event: z.infer<typeof eventSchema>) =>
  `statuscake:${event.checkId}:${event.status}:${event.previouslyObservedAt}`;

export const uptimeEvents = triggerGroup(spec, {
  key: 'uptime_events',
  name: 'Uptime Events',
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const owner = account(ctx.auth.token);
      const saved =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'StatusCake polling checkpoint is invalid.'
            );
      const prior = saved?.account === owner ? saved : null;
      const observedAt = Math.max(Date.now(), (prior?.observedAt ?? 0) + 1);
      const client = new Client(ctx.auth);
      const checks = new Map<string, z.infer<typeof checkSchema>>();
      const limit = 100;
      let total: number | undefined;
      for (let page = 1; page <= 10; page++) {
        const { data, metadata } = await client.listUptimeTests({
          limit,
          page,
          nouptime: true
        });
        if (metadata.page !== page || (total !== undefined && total !== metadata.total_count))
          throw createApiServiceError(
            'StatusCake uptime checks changed during polling. Retrying is required.'
          );
        if (metadata.page_count > 10 || metadata.total_count > 1000)
          throw createApiServiceError(
            'StatusCake uptime events support at most 1,000 accessible uptime checks.'
          );
        total = metadata.total_count;
        for (const row of data) {
          const item = parseWithServiceError(
            checkSchema,
            row,
            'StatusCake returned invalid uptime status.'
          );
          if (checks.has(item.id))
            throw createApiServiceError(
              'StatusCake returned duplicate checks during polling. Retrying is required.'
            );
          checks.set(item.id, item);
        }
        if (page >= metadata.page_count) break;
      }
      if (checks.size !== total)
        throw createApiServiceError(
          'StatusCake returned an incomplete uptime list. Retrying is required.'
        );
      const states: Record<string, z.infer<typeof status>> = {};
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      for (const check of checks.values()) {
        if (check.paused) continue;
        states[check.id] = check.status;
        const previousStatus = prior?.checks[check.id];
        if (prior && previousStatus && previousStatus !== check.status) {
          const payload = {
            checkId: check.id,
            checkName: check.name,
            status: check.status,
            previousStatus,
            previouslyObservedAt: prior.observedAt,
            observedAt
          };
          events.push({ payload, idempotencyKey: id(payload) });
        }
      }
      return { events, updatedState: { account: owner, observedAt, checks: states } };
    }
  })
  .routingMatchers(async ({ auth }) => [{ account: account(auth.token) }])
  .build();

const make = (state: 'up' | 'down', key: string, name: string, description: string) =>
  SlateTrigger.create(spec, { key, name, description })
    .triggerGroup(uptimeEvents)
    .input(eventSchema)
    .output(eventSchema)
    .eventAttributes(['checkId', 'status'])
    .matches(value => {
      const result = eventSchema.safeParse(value);
      return (
        result.success && result.data.status === state && result.data.previousStatus !== state
      );
    })
    .map(async ({ input }) => ({ type: `uptime.${state}`, id: id(input), output: input }))
    .build();

export const uptimeDown = make(
  'down',
  'uptime_down',
  'Uptime Check Down',
  'Runs when polling observes a check change from up to down.'
);
export const uptimeUp = make(
  'up',
  'uptime_up',
  'Uptime Check Recovered',
  'Runs when polling observes a check change from down to up.'
);
