import { assertNewPageToken, parseWithServiceError, SlateTrigger, triggerGroup } from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { frontServiceError } from '../lib/errors';
import { normalizeFrontPageToken } from '../lib/pagination';
import { spec } from '../spec';

const companyId = z.string().regex(/^cmp_[a-z0-9]+$/);
const type = z.enum(['assign', 'inbound']);
const event = z.object({
  id: z.string().regex(/^evt_[a-z0-9]+$/),
  type,
  emitted_at: z.number().nonnegative(),
  conversation: z.object({ id: z.string().min(1), subject: z.string().nullish() }),
  target: z.object({ data: z.object({ id: z.string().min(1) }) })
});
const payload = event.extend({ companyId });
const page = z.object({
  _results: z.array(event).max(15),
  _pagination: z.object({ next: z.string().max(4096).nullish() }).optional()
});
const token = z.string().min(1).max(2048);
const time = z.number().int().nonnegative().max(8_640_000_000_000_000);
const state = z
  .object({
    companyId,
    from: time,
    pending: z.object({ until: time, tokens: z.array(token).min(1).max(16) }).optional()
  })
  .refine(value => !value.pending || value.pending.until > value.from);
const eventId = (e: z.infer<typeof payload>) => `${e.companyId}:${e.id}`;
const getIdentity = async (client: Client) =>
  parseWithServiceError(
    z.object({ id: companyId }),
    await client.getTokenIdentity(),
    'Could not verify the connected Front company.'
  );

// https://dev.frontapp.com/reference/events — filter by emitted_at, not creation order.
export const activityEvents = triggerGroup(spec, {
  key: 'activity_events',
  name: 'Activity Events',
  eventSchema: payload
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const client = new Client({ token: ctx.auth.token });
      const { id } = await getIdentity(client);
      if (ctx.input.state == null)
        return { events: [], updatedState: { companyId: id, from: Date.now() } };
      const saved = parseWithServiceError(
        state,
        ctx.input.state,
        'Invalid Front events checkpoint.'
      );
      if (saved.companyId !== id)
        throw frontServiceError('Front events checkpoint belongs to a different company.');

      const until =
        saved.pending?.until ?? Math.min(Date.now() - 120_000, saved.from + 6 * 3600_000);
      if (until <= saved.from) return { events: [] };
      const tokens = [...(saved.pending?.tokens ?? [])];
      const visited = new Set(tokens);
      const emitted = new Set<string>();
      const events: { payload: z.infer<typeof payload>; idempotencyKey: string }[] = [];

      for (let i = 0; i < 10; i++) {
        const result = parseWithServiceError(
          page,
          await client.listEventsForPolling({
            // Ask for one extra millisecond at the lower edge so either inclusive
            // or exclusive API bounds work; select the half-open interval locally.
            after: (saved.from - 1) / 1000,
            before: until / 1000,
            types: type.options,
            pageToken: tokens.at(-1)
          }),
          'Invalid Front event page.'
        );
        for (const raw of result._results) {
          const at = Math.round(raw.emitted_at * 1000);
          if (at < saved.from - 1 || at > until)
            throw frontServiceError('Front returned an event outside the requested window.');
          if (at < saved.from || at >= until) continue;
          const data = { ...raw, companyId: id };
          const key = eventId(data);
          if (emitted.has(key)) continue;
          emitted.add(key);
          events.push({ payload: data, idempotencyKey: key });
        }
        if (!result._pagination?.next)
          return { events, updatedState: { companyId: id, from: until } };
        const next = parseWithServiceError(
          token,
          normalizeFrontPageToken(result._pagination.next),
          'Invalid Front event page token.'
        );
        assertNewPageToken(visited, next, () =>
          frontServiceError('Front repeated an event page token.')
        );
        tokens.push(next);
      }
      return {
        events,
        updatedState: { ...saved, pending: { until, tokens: tokens.slice(-16) } }
      };
    }
  })
  .routingMatchers(async ctx => [
    { companyId: (await getIdentity(new Client({ token: ctx.auth.token }))).id }
  ])
  .build();

const output = z.object({
  eventId: event.shape.id,
  companyId,
  emittedAt: z.number(),
  conversationId: z.string(),
  subject: z.string().optional(),
  teammateId: z.string().optional(),
  messageId: z.string().optional()
});

export const activityTriggers = (
  [
    ['assign', 'conversation_assigned', 'Conversation Assigned', 'conversation.assigned'],
    ['inbound', 'message_received', 'Message Received', 'message.received']
  ] as const
).map(([kind, key, name, mappedType]) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(activityEvents)
    .input(payload)
    .output(output)
    .eventAttributes(['companyId', 'conversationId', 'teammateId', 'messageId'])
    .matches(value => {
      const parsed = payload.safeParse(value);
      return parsed.success && parsed.data.type === kind;
    })
    .map(async ({ input }) => ({
      type: mappedType,
      id: eventId(input),
      output: {
        eventId: input.id,
        companyId: input.companyId,
        emittedAt: input.emitted_at,
        conversationId: input.conversation.id,
        subject: input.conversation.subject ?? undefined,
        ...(kind === 'assign'
          ? { teammateId: input.target.data.id }
          : { messageId: input.target.data.id })
      }
    }))
    .build()
);
