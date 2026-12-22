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

const time = z.number().int().nonnegative();
const stateSchema = z.object({ account: z.string(), through: time });
const checkSchema = z.object({
  id: z.number().int().positive(),
  name: z.string(),
  status: z.enum(['up', 'down', 'unconfirmed_down', 'unknown', 'paused']),
  lastdownstart: time.nullish(),
  lastdownend: time.nullish()
});
const eventSchema = z.object({
  checkId: z.number().int().positive(),
  checkName: z.string(),
  status: z.enum(['down', 'up']),
  changedAt: time
});
const account = (auth: { token: string; accountEmail?: string }) =>
  createHash('sha256')
    .update(JSON.stringify([auth.token, auth.accountEmail ?? null]))
    .digest('hex');
const id = (event: z.infer<typeof eventSchema>) =>
  `pingdom:${event.checkId}:${event.status}:${event.changedAt}`;

export const uptimeEvents = triggerGroup(spec, {
  key: 'uptime_events',
  name: 'Uptime Events',
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const owner = account(ctx.auth);
      const through = Math.max(0, Math.floor(Date.now() / 1000) - 60);
      const previous =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'Pingdom polling checkpoint is invalid.'
            );
      if (!previous || previous.account !== owner)
        return { events: [], updatedState: { account: owner, through } };
      if (through <= previous.through) return { events: [] };
      const client = new Client(ctx.auth);
      const limit = 2500;
      const { checks, counts } = await client.listChecks({ limit });
      if (
        (counts?.filtered ?? counts?.total ?? checks.length) > checks.length ||
        checks.length >= limit
      )
        throw createApiServiceError(
          'Pingdom uptime events support fewer than 2,500 accessible checks per connection.'
        );
      const events = new Map<string, z.infer<typeof eventSchema>>();
      for (const row of checks) {
        const check = parseWithServiceError(
          checkSchema,
          row,
          'Pingdom returned invalid check status or downtime timestamps.'
        );
        for (const [status, changedAt] of [
          ['down', check.lastdownstart],
          // During an outage, Pingdom reports lasttesttime as lastdownend.
          ['up', check.status === 'up' ? check.lastdownend : undefined]
        ] as const) {
          if (!changedAt || changedAt <= previous.through || changedAt > through) continue;
          const event = { checkId: check.id, checkName: check.name, status, changedAt };
          events.set(id(event), event);
        }
      }
      return {
        events: [...events.values()]
          .sort((a, b) => a.changedAt - b.changedAt)
          .map(payload => ({ payload, idempotencyKey: id(payload) })),
        updatedState: { account: owner, through }
      };
    }
  })
  .routingMatchers(async ({ auth }) => [{ account: account(auth) }])
  .build();

const make = (status: 'down' | 'up', key: string, name: string, description: string) =>
  SlateTrigger.create(spec, { key, name, description })
    .triggerGroup(uptimeEvents)
    .input(eventSchema)
    .output(eventSchema)
    .eventAttributes(['checkId', 'status'])
    .matches(value => {
      const result = eventSchema.safeParse(value);
      return result.success && result.data.status === status;
    })
    .map(async ({ input }) => ({ type: `uptime.${status}`, id: id(input), output: input }))
    .build();

export const uptimeDown = make(
  'down',
  'uptime_down',
  'Uptime Check Down',
  'Runs when an uptime check records new downtime.'
);
export const uptimeUp = make(
  'up',
  'uptime_up',
  'Uptime Check Recovered',
  'Runs when an uptime check records a recovery.'
);
