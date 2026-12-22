import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const groupKey = 'subscriber_events';
const type = 'subscriber.created';
const id = z.string().regex(/^[A-Za-z0-9_-]+$/);
const timestamp = z.iso.datetime({ offset: true });
const eventSchema = z.object({
  type: z.literal(type),
  accountId: id,
  subscriberId: id,
  // SMS-only subscribers have no email address.
  email: z.string().nullish(),
  status: z.string(),
  createdAt: timestamp
});
const outputSchema = eventSchema.omit({ type: true });
const pageSchema = z.object({
  meta: z.object({
    page: z.number().int().positive(),
    total_pages: z.number().int().nonnegative()
  }),
  subscribers: z.array(
    z.object({
      id,
      email: z.string().nullish(),
      status: z.string(),
      created_at: timestamp
    })
  )
});
const stateSchema = z
  .object({
    since: z.iso.datetime(),
    pending: z
      .object({
        until: z.iso.datetime(),
        accountIds: z.array(id).nonempty(),
        page: z.number().int().positive()
      })
      .optional()
  })
  .refine(({ since, pending }) => !pending || Date.parse(pending.until) > Date.parse(since));
const eventKey = (event: z.infer<typeof eventSchema>) =>
  `${event.accountId}:${type}:${event.subscriberId}`;

const accounts = async (client: Client) => {
  const { accounts } = await client.listAccounts();
  return [
    ...new Set(
      parseWithServiceError(
        z.array(z.object({ id })),
        accounts,
        'Drip returned invalid account identifiers.'
      ).map(account => account.id)
    )
  ];
};

export const subscriberEvents = triggerGroup(spec, {
  key: groupKey,
  name: 'Subscriber Events',
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    async pollEvents(ctx) {
      const { state } = ctx.input;
      if (state === null)
        return { events: [], updatedState: { since: new Date(Date.now()).toISOString() } };
      const { since, pending } = parseWithServiceError(
        stateSchema,
        state,
        'Drip polling state is invalid.'
      );
      // Keep the half-open window fixed until every account has been read.
      const until = pending?.until ?? new Date(Date.now() - 120_000).toISOString();
      const from = Date.parse(since);
      const end = Date.parse(until);
      if (end <= from) return { events: [] };
      const after = new Date(from - 1000).toISOString(); // the API's lower bound is exclusive
      const events = new Map<string, z.infer<typeof eventSchema>>();
      const batch = (updatedState: z.infer<typeof stateSchema>) => ({
        events: [...events].map(([idempotencyKey, payload]) => ({ idempotencyKey, payload })),
        updatedState
      });
      const accessible = new Set(await accounts(new Client(ctx.auth)));
      const accountIds = pending?.accountIds ?? [...accessible];
      let remaining = 20;
      for (const [index, accountId] of accountIds.entries()) {
        if (!accessible.has(accountId)) continue;
        const client = new Client({ ...ctx.auth, accountId });
        for (let page = index === 0 ? (pending?.page ?? 1) : 1; ; page++) {
          if (remaining === 0) {
            return batch({
              since,
              pending: { until, accountIds: accountIds.slice(index), page }
            });
          }
          remaining--;
          const result = parseWithServiceError(
            pageSchema,
            await client.listSubscribers({
              status: 'all',
              subscribedBefore: until,
              subscribedAfter: after,
              page,
              perPage: 1000
            }),
            'Drip returned invalid subscriber polling data.'
          );
          if (result.meta.page !== page)
            throw createApiServiceError('Drip returned an unexpected subscriber page number.');
          for (const subscriber of result.subscribers) {
            const created = Date.parse(subscriber.created_at);
            if (created < from || created >= end) continue;
            const event: z.infer<typeof eventSchema> = {
              type,
              accountId,
              subscriberId: subscriber.id,
              email: subscriber.email,
              status: subscriber.status,
              createdAt: subscriber.created_at
            };
            events.set(eventKey(event), event);
          }
          if (page >= result.meta.total_pages) break;
        }
      }
      return batch({ since: until });
    }
  })
  .routingMatchers(async ctx =>
    (await accounts(new Client(ctx.auth))).map(accountId => ({ accountId }))
  )
  .build();

export const subscriberCreated = SlateTrigger.create(spec, {
  key: 'subscriber_created',
  name: 'Subscriber Created'
})
  .triggerGroup(subscriberEvents)
  .input(eventSchema)
  .output(outputSchema)
  .eventAttributes(['accountId', 'subscriberId', 'status'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input: { type, ...output } }) => ({
    type,
    id: eventKey({ type, ...output }),
    output
  }))
  .build();
