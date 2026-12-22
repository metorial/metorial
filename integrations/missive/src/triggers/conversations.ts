import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const eventType = 'conversation.created';
const pageBudget = 20;
const timestamp = z.number().int().min(0).max(8_640_000_000_000);
const checkpoint = z.object({
  version: z.literal(1),
  userId: z.string().min(1),
  through: timestamp,
  pending: z.object({ end: timestamp, cursor: timestamp }).optional()
});
const outputSchema = z.object({
  conversationId: z.string().min(1),
  organizationId: z.string().min(1).optional(),
  teamId: z.string().min(1).optional(),
  subject: z.string().optional(),
  webUrl: z.string().optional(),
  createdAt: z.iso.datetime()
});
const eventSchema = outputSchema.extend({ type: z.literal(eventType) });
const providerPage = z.object({
  conversations: z.array(
    z.object({
      id: z.string().min(1),
      created_at: timestamp.optional(), // Guest records only have an ID and last activity.
      last_activity_at: timestamp,
      subject: z.string().nullish(),
      organization: z.object({ id: z.string().min(1) }).nullish(),
      team: z.object({ id: z.string().min(1) }).nullish(),
      web_url: z.string().nullish()
    })
  )
});
const usersPage = z.object({
  users: z.array(z.object({ id: z.string().min(1), me: z.boolean().optional() }))
});
const idFor = (event: z.infer<typeof outputSchema>) =>
  `conversation:${event.conversationId}:created`;

const getUserId = async (client: Client) => {
  const limit = 200;
  for (let offset = 0; offset < 1000; offset += limit) {
    const result = parseWithServiceError(
      usersPage,
      await client.listUsers({ limit, offset }),
      'Missive returned an invalid users page.'
    );
    const owner = result.users.find(user => user.me);
    if (owner) return owner.id;
    if (result.users.length < limit) break;
  }
  throw createApiServiceError(
    'Missive did not identify the API token owner within five pages.'
  );
};

export const conversationEvents = triggerGroup(spec, {
  key: 'conversation_events',
  name: 'Conversation Events',
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const client = new Client(ctx.auth);
      const userId = await getUserId(client);
      const now = Math.floor(Date.now() / 1000);
      if (ctx.input.state === null)
        return { events: [], updatedState: { version: 1, userId, through: now } };
      const saved = parseWithServiceError(
        checkpoint,
        ctx.input.state,
        'The Missive conversation checkpoint is invalid.'
      );
      if (userId !== saved.userId)
        throw createApiServiceError(
          'The Missive API token owner no longer matches the conversation checkpoint.'
        );
      const { pending, ...completed } = saved;
      const end = pending?.end ?? now - 60;
      if (pending && (end <= saved.through || pending.cursor < saved.through))
        throw createApiServiceError(
          'The Missive conversation continuation window is invalid.'
        );
      if (end <= saved.through) return { events: [] };
      const limit = 50;
      const events = new Map<string, z.infer<typeof eventSchema>>();
      const collectedEvents = () =>
        [...events].map(([idempotencyKey, payload]) => ({ idempotencyKey, payload }));
      let until = pending?.cursor;
      for (let page = 0; page < pageBudget; page++) {
        const params = { all: true, limit, ...(until === undefined ? {} : { until }) };
        const result = parseWithServiceError(
          providerPage,
          await client.listConversations(params),
          'Missive returned an invalid conversations page.'
        );
        let lastActivity = until ?? Number.POSITIVE_INFINITY;
        for (const conversation of result.conversations) {
          if (conversation.last_activity_at > lastActivity)
            throw createApiServiceError(
              'Missive returned conversations out of activity order.'
            );
          lastActivity = conversation.last_activity_at;
          const created = conversation.created_at;
          if (created === undefined || created < saved.through || created >= end) continue;
          const event = {
            type: eventType,
            conversationId: conversation.id,
            organizationId: conversation.organization?.id,
            teamId: conversation.team?.id,
            subject: conversation.subject ?? undefined,
            webUrl: conversation.web_url ?? undefined,
            createdAt: new Date(created * 1000).toISOString()
          } satisfies z.infer<typeof eventSchema>;
          events.set(idFor(event), event);
        }
        // For this endpoint Missive documents a short page or a page with
        // one shared activity timestamp as terminal, even above the floor.
        // Send the exact oldest timestamp on nonterminal pages; subtracting
        // a second is documented for Tasks, not Conversations.
        const tied = lastActivity === result.conversations[0]?.last_activity_at;
        if (result.conversations.length < limit || tied || lastActivity < saved.through) {
          if (tied && result.conversations.length >= limit && lastActivity >= saved.through)
            ctx.warn('missive_conversation_poll_tied_terminal_page');
          return {
            events: collectedEvents(),
            updatedState: { ...completed, through: end }
          };
        }
        until = lastActivity;
      }
      return {
        events: collectedEvents(),
        // The remaining activity range is unread until the next poll.
        updatedState: { ...completed, pending: { end, cursor: until } }
      };
    }
  })
  .routingMatchers(async ctx => [{ userId: await getUserId(new Client(ctx.auth)) }])
  .build();

export const conversationCreated = SlateTrigger.create(spec, {
  key: 'conversation_created',
  name: 'Conversation Created',
  description: 'When a new Missive conversation appears in the connected user’s All mailbox.'
})
  .triggerGroup(conversationEvents)
  .input(eventSchema)
  .output(outputSchema)
  .eventAttributes(['conversationId', 'organizationId', 'teamId'])
  .matches(value => eventSchema.safeParse(value).success)
  .map(async ({ input: { type, ...output } }) => ({ type, id: idFor(output), output }))
  .build();
