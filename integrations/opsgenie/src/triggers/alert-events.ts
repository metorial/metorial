import { SlateTrigger, triggerGroup } from 'slates';
import { z } from 'zod';
import { OpsGenieClient } from '../lib/client';
import { opsgenieServiceError } from '../lib/errors';
import { spec } from '../spec';

const minute = 60_000;
const indexLag = 5 * minute;
const maxWindow = 60 * minute;
const maxRequests = 8;
const pageSize = 100;
const alertSchema = z.object({
  id: z.string().min(1).max(128),
  createdAt: z.iso.datetime({ offset: true }),
  message: z.string(),
  alias: z.string().nullish(),
  priority: z.enum(['P1', 'P2', 'P3', 'P4', 'P5'])
});
const listSchema = z.object({
  data: z.array(alertSchema).max(pageSize),
  paging: z.object({ next: z.string().nullish() }).optional()
});
const clockSchema = z.number().int().min(0).max(8.64e15);
const stateSchema = z
  .object({
    account: z.string().min(1),
    from: clockSchema,
    splitEnd: clockSchema.optional()
  })
  .refine(
    value =>
      value.splitEnd === undefined ||
      (value.splitEnd > value.from && value.splitEnd - value.from <= maxWindow)
  );

const eventSchema = z.object({
  type: z.literal('alert.created'),
  account: z.string().min(1),
  alert: alertSchema
});
const eventId = (account: string, alertId: string) => JSON.stringify([account, alertId]);

async function accountIdentity(client: OpsGenieClient, instance: 'us' | 'eu') {
  const account = z
    .object({
      name: z.string().min(1),
      id: z.string().min(1).optional()
    })
    .safeParse(await client.getAccount());
  if (!account.success)
    throw opsgenieServiceError('Opsgenie did not return an account identity.');
  return JSON.stringify([instance, account.data.id ?? account.data.name]);
}

export let alertEvents = triggerGroup(spec, {
  key: 'alert_events',
  name: 'Alert Events',
  description: 'Receive events for new alerts visible in an Opsgenie account.',
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const { instance } = ctx.config;
      const client = new OpsGenieClient({ ...ctx.auth, instance });
      const account = await accountIdentity(client, instance);
      const now = Date.now();
      if (ctx.input.state === null)
        return { events: [], updatedState: { account, from: now } };
      const saved = stateSchema.safeParse(ctx.input.state);
      if (!saved.success || saved.data.account !== account) {
        throw opsgenieServiceError(
          'The saved alert checkpoint does not match this Opsgenie account.'
        );
      }

      let { from, splitEnd } = saved.data;
      const cutoff = now - indexLag;
      const events = new Map<
        string,
        { payload: z.infer<typeof eventSchema>; idempotencyKey: string }
      >();
      for (let calls = 0; calls < maxRequests && from < cutoff; calls++) {
        const until = Math.min(splitEnd ?? from + maxWindow, cutoff);
        const page = listSchema.safeParse(
          await client.listAlerts({
            query: `createdAt >= ${from} AND createdAt < ${until}`,
            limit: pageSize,
            sort: 'createdAt',
            order: 'asc'
          })
        );
        if (!page.success)
          throw opsgenieServiceError('Opsgenie returned an invalid alert page.');
        for (const alert of page.data.data) {
          const created = Date.parse(alert.createdAt);
          if (created < from || created >= until) {
            throw opsgenieServiceError(
              'Opsgenie returned an alert outside the requested time range.'
            );
          }
        }
        // Avoid offset pagination: equal timestamps have no documented unique secondary sort.
        // Only commit a range when it fits in one page, then start the next range at its end.
        if (page.data.data.length === pageSize || page.data.paging?.next) {
          if (until - from === 1) {
            throw opsgenieServiceError(
              'Opsgenie alert volume exceeded one page at a single timestamp.'
            );
          }
          splitEnd = from + Math.floor((until - from) / 2);
          continue;
        }
        for (const alert of page.data.data) {
          const idempotencyKey = eventId(account, alert.id);
          events.set(idempotencyKey, {
            idempotencyKey,
            payload: { type: 'alert.created', account, alert }
          });
        }
        from = until;
        splitEnd = undefined;
      }
      return {
        events: [...events.values()],
        updatedState: splitEnd === undefined ? { account, from } : { account, from, splitEnd }
      };
    }
  })
  .routingMatchers(async ctx => [
    {
      account: await accountIdentity(
        new OpsGenieClient({ ...ctx.auth, instance: ctx.config.instance }),
        ctx.config.instance
      )
    }
  ])
  .build();

export let alertCreated = SlateTrigger.create(spec, {
  key: 'alert_created',
  name: 'Alert Created',
  description: 'Receive an event when a new Opsgenie alert is created.'
})
  .triggerGroup(alertEvents)
  .input(eventSchema)
  .output(
    z.object({
      alertId: z.string(),
      createdAt: z.iso.datetime({ offset: true }),
      message: z.string(),
      alias: z.string().nullable(),
      priority: alertSchema.shape.priority
    })
  )
  .eventAttributes(['alertId', 'priority'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input: { account, alert, type } }) => ({
    id: eventId(account, alert.id),
    type,
    output: {
      alertId: alert.id,
      createdAt: alert.createdAt,
      message: alert.message,
      alias: alert.alias ?? null,
      priority: alert.priority
    }
  }))
  .build();
