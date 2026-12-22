import {
  assertNewPageToken,
  createApiServiceError,
  SlateTrigger,
  seenEntryKey,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const changes = [
  'fibery.entity/create',
  'fibery.entity/update',
  'fibery.entity/delete'
] as const;
const accountSchema = z.string().regex(/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i);
const maxPages = 15;
const cursor = z.string().min(1).max(2048);
const checkpoint = z.object({
  account: accountSchema,
  through: z.iso.datetime(),
  pending: z
    .object({
      until: z.iso.datetime(),
      sinceItem: cursor,
      recent: z.array(z.string().regex(/^[A-Za-z0-9_-]{16}$/)).max(maxPages * 2)
    })
    .optional()
});
const row = z.object({
  id: z.string().min(1),
  action: z.enum(changes),
  date: z.iso.datetime({ offset: true }),
  sequenceId: z.string().min(1),
  type: z.object({ id: z.string().min(1), name: z.string(), title: z.string() }).passthrough(),
  entity: z
    .object({
      id: z.string().min(1),
      name: z.string().nullish(),
      publicId: z.string().nullish()
    })
    .passthrough(),
  author: z
    .object({ id: z.string().min(1), name: z.string().nullish() })
    .passthrough()
    .nullish(),
  changedValues: z
    .array(
      z
        .object({
          field: z
            .object({ id: z.string(), name: z.string(), title: z.string() })
            .passthrough(),
          currentValue: z.unknown(),
          previousValue: z.unknown()
        })
        .passthrough()
    )
    .optional()
});
const page = z.object({
  items: z.array(row),
  nextPage: z.object({
    hasNext: z.boolean(),
    sinceItem: cursor.nullish(),
    hasNextLimited: z.boolean().optional()
  })
});
const eventSchema = row.extend({ account: accountSchema });
const outputSchema = z.object({
  historyId: z.string(),
  sequenceId: z.string(),
  databaseId: z.string(),
  databaseName: z.string(),
  entityId: z.string(),
  entityName: z.string().nullish(),
  entityPublicId: z.string().nullish(),
  occurredAt: row.shape.date,
  author: row.shape.author,
  changedValues: row.shape.changedValues
});
const error = (message: string) =>
  createApiServiceError(message, { reason: 'fibery_history' });
const identity = (accountName: string) => {
  const parsed = accountSchema.safeParse(accountName);
  if (!parsed.success) throw error('Enter a valid Fibery workspace subdomain.');
  return { account: parsed.data.toLowerCase() };
};
const keyOf = (event: z.infer<typeof eventSchema>) => `${event.account}:${event.id}`;

export const entityHistory = triggerGroup(spec, {
  key: 'entity_history',
  name: 'Entity History',
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const { account } = identity(ctx.config.accountName);
      const now = Date.now();
      if (ctx.input.state == null)
        return { events: [], updatedState: { account, through: new Date(now).toISOString() } };

      const saved = checkpoint.safeParse(ctx.input.state);
      if (
        !saved.success ||
        saved.data.account !== account ||
        Date.parse(saved.data.through) > now
      )
        throw error('The history checkpoint does not match the connected Fibery workspace.');
      const from = Date.parse(saved.data.through);
      // Bound the search window during catch-up and leave one minute for indexing.
      const availableUntil = Math.min(now - 60_000, from + 3_600_000);
      const to = saved.data.pending ? Date.parse(saved.data.pending.until) : availableUntil;
      if (saved.data.pending && (to <= from || to > availableUntil))
        throw error('The pending Fibery history window is invalid.');
      if (to <= from) return { events: [] };
      const timeframe = { start: saved.data.through, end: new Date(to).toISOString() };
      const client = new Client({ accountName: account, token: ctx.auth.token });
      const events = new Map<string, z.infer<typeof eventSchema>>();
      const mappedEvents = () =>
        [...events].map(([idempotencyKey, payload]) => ({ idempotencyKey, payload }));
      const cursors = new Set(saved.data.pending?.recent);
      let sinceItem = saved.data.pending?.sinceItem;
      if (sinceItem) cursors.add(seenEntryKey(sinceItem));
      for (let index = 0; index < maxPages; index++) {
        const result = page.safeParse(
          await client.searchHistory({
            where: [{ field: 'action', operator: 'in', value: [...changes] }],
            limit: 50,
            timeframe,
            ...(sinceItem === undefined ? {} : { sinceItem })
          })
        );
        if (!result.success) throw error('Fibery returned an invalid history page.');
        for (const item of result.data.items) {
          const date = Date.parse(item.date);
          if (date < from || date >= to) continue;
          const payload = { ...item, account };
          events.set(keyOf(payload), payload);
        }
        const next = result.data.nextPage;
        if (next.hasNextLimited)
          throw error('The Fibery plan limits access to the requested history window.');
        if (!next.hasNext) {
          return {
            events: mappedEvents(),
            updatedState: { account, through: timeframe.end }
          };
        }
        sinceItem = next.sinceItem ?? undefined;
        if (!sinceItem) throw error('Fibery omitted the next history cursor.');
        assertNewPageToken(cursors, seenEntryKey(sinceItem), () =>
          error('Fibery repeated a history cursor.')
        );
      }
      if (!sinceItem) throw error('Fibery omitted the next history cursor.');
      return {
        events: mappedEvents(),
        updatedState: {
          account,
          through: saved.data.through,
          pending: {
            until: timeframe.end,
            sinceItem,
            recent: [...cursors].slice(-maxPages * 2)
          }
        }
      };
    }
  })
  .routingMatchers(async ctx => [identity(ctx.config.accountName)])
  .build();

function entityTrigger(
  action: (typeof changes)[number],
  key: string,
  name: string,
  type: string
) {
  return SlateTrigger.create(spec, { key, name })
    .triggerGroup(entityHistory)
    .input(eventSchema)
    .output(outputSchema)
    .eventAttributes(['entityId', 'databaseId'])
    .matches(payload => {
      const event = eventSchema.safeParse(payload);
      return event.success && event.data.action === action;
    })
    .map(async ({ input }) => ({
      id: keyOf(input),
      type,
      output: {
        historyId: input.id,
        sequenceId: input.sequenceId,
        databaseId: input.type.id,
        databaseName: input.type.title,
        entityId: input.entity.id,
        entityName: input.entity.name,
        entityPublicId: input.entity.publicId,
        occurredAt: input.date,
        author: input.author,
        changedValues: input.changedValues
      }
    }))
    .build();
}

export const entityCreated = entityTrigger(
  changes[0],
  'entity_created',
  'Entity Created',
  'entity.created'
);
export const entityUpdated = entityTrigger(
  changes[1],
  'entity_updated',
  'Entity Updated',
  'entity.updated'
);
export const entityDeleted = entityTrigger(
  changes[2],
  'entity_deleted',
  'Entity Deleted',
  'entity.deleted'
);
