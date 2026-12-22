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
const minute = 60_000;
const lookback = 60 * minute;
const pageBudget = 20;
const outputSchema = z.object({
  brandSubdomain: z.string().min(1),
  conversationSlug: z.string().min(1),
  channelSlug: z.string().min(1),
  subject: z.string(),
  status: z.number().int(),
  createdAt: z.iso.datetime({ offset: true })
});
const eventSchema = outputSchema.extend({ type: z.literal(eventType) });
const checkpointIdentity = {
  brandSubdomain: z.string().min(1),
  loginEmail: z.string().min(1)
};
const timestamp = z.number().int().nonnegative();
const checkpoint = z.discriminatedUnion('version', [
  z.object({ version: z.literal(1), ...checkpointIdentity, through: timestamp }),
  z.object({
    version: z.literal(2),
    ...checkpointIdentity,
    activatedAt: timestamp,
    lastScanEnd: timestamp
  })
]);
const pageSchema = z.object({
  page_count: z.number().int().nonnegative(),
  conversations: z.array(
    z.object({
      slug: z.string().min(1),
      category: z.object({ slug: z.string().min(1) }),
      subject: z.string().nullish(),
      status: z.number().int(),
      created_at: z.iso.datetime({ offset: true })
    })
  )
});
const identity = (brandSubdomain: string, loginEmail: string) => ({
  brandSubdomain: brandSubdomain.toLowerCase(),
  loginEmail: loginEmail.trim().toLowerCase()
});
const idFor = (event: z.infer<typeof outputSchema>) =>
  `${event.brandSubdomain}:conversation:${event.conversationSlug}:created`;

export const conversationEvents = triggerGroup(spec, {
  key: 'conversation_events',
  name: 'Conversation Events',
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const current = identity(ctx.config.brandSubdomain, ctx.auth.loginEmail);
      const client = new Client({ ...ctx.auth, brandSubdomain: current.brandSubdomain });
      if (ctx.input.state === null) {
        const activatedAt = Date.now();
        parseWithServiceError(
          pageSchema,
          await client.listConversations({ filter: 'all', page: 1 }),
          'Re:amaze returned an invalid conversations page.'
        );
        return {
          events: [],
          updatedState: { version: 2, ...current, activatedAt, lastScanEnd: activatedAt }
        };
      }
      const saved = parseWithServiceError(
        checkpoint,
        ctx.input.state,
        'The Re:amaze conversation checkpoint is invalid.'
      );
      if (
        saved.brandSubdomain !== current.brandSubdomain ||
        saved.loginEmail !== current.loginEmail
      )
        throw createApiServiceError(
          'The Re:amaze brand or account no longer matches the conversation checkpoint.'
        );
      const { activatedAt, lastScanEnd } =
        saved.version === 1
          ? { activatedAt: saved.through, lastScanEnd: saved.through }
          : saved;
      if (lastScanEnd < activatedAt)
        throw createApiServiceError('The Re:amaze conversation scan state is invalid.');
      const end = Date.now() - minute;
      if (end <= activatedAt || end < lastScanEnd) return { events: [] };
      // Re-read a rolling overlap from the head. Numbered pages can shift
      // between requests, so neither the last page nor lastScanEnd can be a
      // correctness checkpoint. Stable event IDs deduplicate the overlap.
      const from = Math.max(activatedAt, end - lookback);
      if (from > lastScanEnd) ctx.warn('reamaze_conversation_poll_gap_beyond_lookback');
      const events = new Map<string, z.infer<typeof eventSchema>>();
      const seen = new Set<string>();
      let previousCreated = Number.POSITIVE_INFINITY;
      let pageCount: number | undefined;
      let exhausted = false;
      let shifted = false;
      for (let page = 1; page <= pageBudget; page++) {
        const result = parseWithServiceError(
          pageSchema,
          await client.listConversations({ filter: 'all', page }),
          'Re:amaze returned an invalid conversations page.'
        );
        pageCount ??= result.page_count;
        if (
          pageCount !== result.page_count ||
          (page < pageCount && !result.conversations.length)
        )
          shifted = true;
        let allOlder = result.conversations.length > 0;
        for (const conversation of result.conversations) {
          const created = Date.parse(conversation.created_at);
          if (created > previousCreated || seen.has(conversation.slug)) shifted = true;
          seen.add(conversation.slug);
          previousCreated = created;
          if (created >= from) allOlder = false;
          if (created < from || created >= end) continue;
          const payload = {
            type: eventType,
            brandSubdomain: current.brandSubdomain,
            conversationSlug: conversation.slug,
            channelSlug: conversation.category.slug,
            subject: conversation.subject ?? '',
            status: conversation.status,
            createdAt: conversation.created_at
          } satisfies z.infer<typeof eventSchema>;
          events.set(idFor(payload), payload);
        }
        if (page >= result.page_count || (!shifted && allOlder)) {
          exhausted = true;
          break;
        }
      }
      if (shifted) ctx.warn('reamaze_conversation_poll_pages_shifted');
      if (!exhausted) ctx.warn('reamaze_conversation_poll_page_budget_reached');
      return {
        events: [...events].map(([idempotencyKey, payload]) => ({ idempotencyKey, payload })),
        updatedState: { version: 2, ...current, activatedAt, lastScanEnd: end }
      };
    }
  })
  .routingMatchers(async ctx => [identity(ctx.config.brandSubdomain, ctx.auth.loginEmail)])
  .build();

export const conversationCreated = SlateTrigger.create(spec, {
  key: 'conversation_created',
  name: 'Conversation Created',
  description: 'When a new Re:amaze conversation appears in the connected brand.'
})
  .triggerGroup(conversationEvents)
  .input(eventSchema)
  .output(outputSchema)
  .eventAttributes(['brandSubdomain', 'conversationSlug', 'channelSlug', 'status'])
  .matches(value => eventSchema.safeParse(value).success)
  .map(async ({ input: { type, ...output } }) => ({ type, id: idFor(output), output }))
  .build();
