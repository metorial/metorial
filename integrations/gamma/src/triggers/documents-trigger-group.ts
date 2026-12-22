import {
  assertNewPageToken,
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { GammaClient } from '../lib/client';
import { spec } from '../spec';

const pageSize = 50;
const cursorHistorySize = 16;
// createdTime precedes the end of generation, so leave time for documents to appear.
const visibilityDelayMs = 300_000;
const id = z.string().min(1).max(256);
const timestamp = z.iso.datetime({ offset: true });
const millis = z.number().int().nonnegative();
const cursor = z.string().min(1).max(2048);
const identitySchema = z.object({ workspaceId: id, userId: id });
const stateSchema = identitySchema.extend({
  since: millis,
  scan: z
    .object({
      until: millis,
      cursors: z.array(cursor).min(1).max(cursorHistorySize),
      lastCreatedTime: millis.optional()
    })
    .optional()
});

const gammaSchema = z.object({
  id,
  title: z.string().max(4096),
  type: z.literal('regular'),
  url: z.url({ protocol: /^https$/ }).max(2048),
  createdTime: timestamp,
  updatedTime: timestamp
});
const pageSchema = z
  .object({
    data: z.array(gammaSchema).max(pageSize),
    hasMore: z.boolean(),
    nextCursor: cursor.nullable()
  })
  .refine(page => page.hasMore === (page.nextCursor !== null));

const outputSchema = z.object({
  workspaceId: id,
  gammaId: id,
  title: gammaSchema.shape.title,
  url: gammaSchema.shape.url,
  createdTime: timestamp,
  updatedTime: timestamp
});
const eventSchema = outputSchema.extend({ kind: z.literal('gamma.created') });
const eventId = (event: z.infer<typeof outputSchema>) =>
  JSON.stringify([event.workspaceId, event.gammaId]);
const getIdentity = async (client: GammaClient) =>
  parseWithServiceError(
    identitySchema,
    await client.getPollIdentity(),
    'Gamma did not return a valid workspace identity.'
  );

export const documentEvents = triggerGroup(spec, {
  key: 'documents',
  name: 'Gamma Documents',
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const state =
        ctx.input.state === null
          ? null
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'The saved Gamma document checkpoint is invalid.'
            );
      const now = Date.now();
      const client = new GammaClient(ctx.auth.token);
      const identity = await getIdentity(client);
      if (!state) return { events: [], updatedState: { ...identity, since: now } };
      if (state.workspaceId !== identity.workspaceId || state.userId !== identity.userId) {
        throw createApiServiceError(
          'The saved Gamma document checkpoint belongs to a different connection.'
        );
      }

      // Keep the window frozen until its last page is read. An empty intermediate
      // page is not a completed scan; the next poll must use its cursor.
      const until = state.scan?.until ?? now - visibilityDelayMs;
      if (state.scan && until <= state.since) {
        throw createApiServiceError('The saved Gamma document scan window is invalid.');
      }
      if (until <= state.since) return { events: [] };
      const cursors = state.scan?.cursors ?? [];
      const page = parseWithServiceError(
        pageSchema,
        await client.listRegularGammas(cursors.at(-1)),
        'Gamma did not return a valid document page.'
      );
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      const seen = new Set<string>();
      let lastCreatedTime = state.scan?.lastCreatedTime;
      for (const gamma of page.data) {
        const created = Date.parse(gamma.createdTime);
        if (lastCreatedTime !== undefined && created > lastCreatedTime) {
          throw createApiServiceError(
            'Gamma documents were not returned in newest-first order.'
          );
        }
        lastCreatedTime = created;
        if (created < state.since || created >= until || seen.has(gamma.id)) continue;
        seen.add(gamma.id);
        const payload = {
          kind: 'gamma.created' as const,
          workspaceId: identity.workspaceId,
          gammaId: gamma.id,
          title: gamma.title,
          url: gamma.url,
          createdTime: gamma.createdTime,
          updatedTime: gamma.updatedTime
        };
        events.push({ payload, idempotencyKey: eventId(payload) });
      }

      if (
        !page.nextCursor ||
        (lastCreatedTime !== undefined && lastCreatedTime < state.since)
      ) {
        return { events, updatedState: { ...identity, since: until } };
      }
      assertNewPageToken(new Set(cursors), page.nextCursor, () =>
        createApiServiceError('Gamma returned a repeated document cursor.')
      );
      return {
        events,
        updatedState: {
          ...identity,
          since: state.since,
          scan: {
            until,
            cursors: [...cursors, page.nextCursor].slice(-cursorHistorySize),
            lastCreatedTime
          }
        }
      };
    }
  })
  .routingMatchers(async ctx => [await getIdentity(new GammaClient(ctx.auth.token))])
  .build();

export const gammaCreated = SlateTrigger.create(spec, {
  key: 'gamma_created',
  name: 'Gamma Created',
  description: 'Detect a newly created document in the connected Gamma workspace.'
})
  .triggerGroup(documentEvents)
  .input(eventSchema)
  .output(outputSchema)
  .eventAttributes(['workspaceId', 'gammaId'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input: { kind, ...output } }) => ({ type: kind, id: eventId(output), output }))
  .build();
