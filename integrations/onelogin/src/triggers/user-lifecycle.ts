import {
  assertNewPageToken,
  createApiServiceError,
  parseWithServiceError,
  pruneSeenEntries,
  SlateTrigger,
  seenEntrySchema,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { OneLoginClient } from '../lib/client';
import { positiveId, tenant } from '../lib/validation';
import { spec } from '../spec';

const outputSchema = z.strictObject({
  eventId: z.number().int().positive(),
  accountId: z.number().int().positive(),
  userId: z.number().int().positive().nullable(),
  occurredAt: z.iso.datetime()
});
const eventSchema = outputSchema.extend({ kind: z.enum(['created', 'deleted']) });
const overlapMs = 5 * 60_000;
const maxWindowMs = 60 * 60_000;
const maxPages = 20;
const maxSeen = maxPages * 50;
const time = z.number().int().nonnegative();
const checkpointSchema = z
  .object({
    subdomain: z.string(),
    accountId: z.number().int().positive(),
    activatedAt: time,
    through: time,
    seen: z.array(seenEntrySchema).max(maxSeen)
  })
  .refine(state => state.activatedAt <= state.through);

function account(auth: { subdomain?: string; accountId?: number }) {
  return {
    subdomain: tenant(auth.subdomain),
    accountId: positiveId(auth.accountId, 'Connection account ID')
  };
}

function eventKey(event: z.infer<typeof outputSchema>) {
  return `${event.accountId}:${event.eventId}`;
}

export const userLifecycleEvents = triggerGroup(spec, {
  key: 'user_lifecycle',
  name: 'User Lifecycle',
  description: 'Watch user account creation and deletion in the connected OneLogin account.',
  eventSchema
})
  .routingMatchers(async ({ auth }) => [account(auth)])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const identity = account(ctx.auth);
      const now = Date.now();
      if (ctx.input.state == null)
        return {
          events: [],
          updatedState: { ...identity, activatedAt: now, through: now, seen: [] }
        };
      const previous = parseWithServiceError(
        checkpointSchema,
        ctx.input.state,
        'Invalid OneLogin lifecycle checkpoint.'
      );
      if (
        previous.accountId !== identity.accountId ||
        previous.subdomain !== identity.subdomain
      )
        throw createApiServiceError(
          'The OneLogin lifecycle checkpoint belongs to another account.'
        );

      const from = Math.max(previous.activatedAt, previous.through - overlapMs);
      const through =
        Math.floor(Math.min(now - overlapMs, previous.through + maxWindowMs) / 1000) * 1000;
      if (through <= previous.through) return { events: [] };
      // v1 range filters have second precision and may exclude equal values.
      const since = new Date(Math.floor(from / 1000) * 1000 - 1000).toISOString();
      const until = new Date(through + 1000).toISOString();
      const client = OneLoginClient.fromContext({ config: {}, auth: ctx.auth, input: {} });
      const cursors = new Set<string>();
      const seen = new Map(previous.seen.map(entry => [entry.key, entry]));
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < maxPages; page++) {
        const { data, next } = await client.listUserLifecycleEvents(since, until, cursor);
        for (const event of data) {
          if (event.account_id !== identity.accountId)
            throw createApiServiceError(
              'OneLogin returned a lifecycle event for another account.'
            );
          const at = Date.parse(event.created_at);
          if (at < from || at > through) continue;
          const payload: z.infer<typeof eventSchema> = {
            eventId: event.id,
            accountId: event.account_id,
            userId: event.user_id ?? null,
            occurredAt: event.created_at,
            kind: event.event_type_id === 13 ? 'created' : 'deleted'
          };
          const key = eventKey(payload);
          if (seen.has(key)) continue;
          seen.set(key, { key, at });
          events.push({ payload, idempotencyKey: key });
        }
        if (!next)
          return {
            events,
            updatedState: {
              ...identity,
              activatedAt: previous.activatedAt,
              through,
              seen: pruneSeenEntries(seen.values(), {
                cutoff: through - overlapMs,
                maxEntries: maxSeen,
                onOverflow: () => {
                  throw createApiServiceError(
                    'OneLogin lifecycle overlap exceeds the polling limit.'
                  );
                }
              })
            }
          };
        assertNewPageToken(cursors, next, () =>
          createApiServiceError('OneLogin repeated a lifecycle continuation cursor.')
        );
        cursor = next;
      }
      throw createApiServiceError('OneLogin lifecycle window exceeds the polling page limit.');
    }
  })
  .build();

function userLifecycleTrigger(kind: 'created' | 'deleted', name: string) {
  return SlateTrigger.create(spec, { key: `user_${kind}`, name })
    .triggerGroup(userLifecycleEvents)
    .input(eventSchema)
    .output(outputSchema)
    .eventAttributes(['accountId', 'userId'])
    .matches(value => eventSchema.safeParse(value).data?.kind === kind)
    .map(async ({ input: { kind: eventKind, ...output } }) => ({
      id: eventKey(output),
      type: `user.${eventKind}`,
      output
    }))
    .build();
}

export const userCreated = userLifecycleTrigger('created', 'User Created');
export const userDeleted = userLifecycleTrigger('deleted', 'User Deleted');
