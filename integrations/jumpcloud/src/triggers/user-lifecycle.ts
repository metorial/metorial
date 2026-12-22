import {
  assertNewPageToken,
  createApiServiceError,
  parseWithServiceError,
  pruneSeenEntries,
  SlateTrigger,
  seenEntryKey,
  seenEntrySchema,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import type { JumpCloudAuth } from '../auth';
import { Client } from '../lib/client';
import { directoryObjectIdSchema, region } from '../lib/validation';
import { spec } from '../spec';

// Directory Insights documents both GUID and 24-character hexadecimal event IDs.
const eventId = z.union([z.guid(), directoryObjectIdSchema]);
const timestamp = z.iso.datetime();
const nativeEventSchema = z.object({
  id: eventId,
  organization: directoryObjectIdSchema,
  timestamp,
  event_type: z.enum(['user_create', 'user_delete']),
  resource: z.object({ id: directoryObjectIdSchema.nullish() }).nullish()
});
const outputSchema = z.strictObject({
  eventId,
  organizationId: directoryObjectIdSchema,
  userId: directoryObjectIdSchema.nullable(),
  occurredAt: timestamp
});
const eventSchema = outputSchema.extend({ kind: z.enum(['created', 'deleted']) });
const lagMs = 5 * 60_000;
const overlapMs = lagMs;
const windowMs = 60 * 60_000;
const maxPages = 10;
const maxSeen = maxPages * 200;
const time = z.number().int().nonnegative();
const checkpointSchema = z
  .object({
    region: z.enum(['us', 'eu', 'in']),
    orgId: directoryObjectIdSchema,
    activatedAt: time,
    through: time,
    seen: z.array(seenEntrySchema).max(maxSeen)
  })
  .refine(state => state.activatedAt <= state.through);

function organization(auth: JumpCloudAuth) {
  if (auth.authType !== 'api_key')
    throw createApiServiceError(
      'JumpCloud user lifecycle events require an API key connection.'
    );
  return {
    region: region(auth.region),
    orgId: parseWithServiceError(
      directoryObjectIdSchema,
      auth.orgId,
      'Fix the JumpCloud connection to one organization before enabling lifecycle events.'
    )
  };
}

function key(event: z.infer<typeof outputSchema>) {
  return `${event.organizationId}:${event.eventId}`;
}

export const userLifecycleEvents = triggerGroup(spec, {
  key: 'user_lifecycle',
  name: 'User Lifecycle',
  description:
    'Watch user account creation and deletion in the connected JumpCloud organization.',
  eventSchema
})
  .routingMatchers(async ({ auth }) => [organization(auth)])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const identity = organization(ctx.auth);
      const now = Date.now();
      if (ctx.input.state == null)
        return {
          events: [],
          updatedState: { ...identity, activatedAt: now, through: now, seen: [] }
        };
      const previous = parseWithServiceError(
        checkpointSchema,
        ctx.input.state,
        'Invalid JumpCloud lifecycle checkpoint.'
      );
      if (previous.orgId !== identity.orgId || previous.region !== identity.region)
        throw createApiServiceError(
          'The JumpCloud lifecycle checkpoint belongs to another organization.'
        );

      const from = Math.max(previous.activatedAt, previous.through - overlapMs);
      const through = Math.min(now - lagMs, previous.through + windowMs);
      if (through <= previous.through) return { events: [] };
      const start = new Date(from).toISOString();
      const end = new Date(through).toISOString();
      const client = new Client({ ...ctx.auth, ...identity });
      const cursors = new Set<string>();
      const seen = new Map(previous.seen.map(entry => [entry.key, entry]));
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      let cursor: unknown;
      for (let page = 0; page < maxPages; page++) {
        const result = await client.listUserLifecycleEvents(start, end, cursor);
        for (const raw of result.events) {
          const event = parseWithServiceError(
            nativeEventSchema,
            raw,
            'JumpCloud returned an event outside the requested lifecycle contract.'
          );
          if (event.organization !== identity.orgId)
            throw createApiServiceError(
              'JumpCloud returned a lifecycle event for another organization.'
            );
          const at = Date.parse(event.timestamp);
          if (at < from || at > through) continue;
          const payload: z.infer<typeof eventSchema> = {
            eventId: event.id,
            organizationId: event.organization,
            userId: event.resource?.id ?? null,
            occurredAt: event.timestamp,
            kind: event.event_type === 'user_create' ? 'created' : 'deleted'
          };
          const idempotencyKey = key(payload);
          const entryKey = seenEntryKey(idempotencyKey);
          if (seen.has(entryKey)) continue;
          seen.set(entryKey, { key: entryKey, at });
          events.push({ payload, idempotencyKey });
        }
        if (!result.hasMore)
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
                    'JumpCloud lifecycle overlap exceeds the polling limit.'
                  );
                }
              })
            }
          };
        cursor = result.searchAfter;
        assertNewPageToken(cursors, JSON.stringify(cursor), () =>
          createApiServiceError('JumpCloud repeated a lifecycle continuation cursor.')
        );
      }
      throw createApiServiceError(
        'JumpCloud lifecycle window exceeds the polling page limit.'
      );
    }
  })
  .build();

function userLifecycleTrigger(kind: 'created' | 'deleted', name: string) {
  return SlateTrigger.create(spec, { key: `user_${kind}`, name })
    .triggerGroup(userLifecycleEvents)
    .input(eventSchema)
    .output(outputSchema)
    .eventAttributes(['organizationId', 'userId'])
    .matches(value => eventSchema.safeParse(value).data?.kind === kind)
    .map(async ({ input: { kind: eventKind, ...output } }) => ({
      id: key(output),
      type: `user.${eventKind}`,
      output
    }))
    .build();
}

export const userCreated = userLifecycleTrigger('created', 'User Created');
export const userDeleted = userLifecycleTrigger('deleted', 'User Deleted');
