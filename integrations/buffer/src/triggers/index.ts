import { assertNewPageToken, parseWithServiceError, SlateTrigger, triggerGroup } from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { invalid } from '../lib/errors';
import { spec } from '../spec';

const type = 'post.created';
const id = z.string().min(1);
const eventSchema = z.object({
  type: z.literal(type),
  organizationId: id,
  postId: id,
  channelId: id,
  channelService: z.string(),
  status: z.string(),
  text: z.string(),
  createdAt: z.iso.datetime({ offset: true })
});
const outputSchema = eventSchema.omit({ type: true });
const eventKey = (event: z.infer<typeof eventSchema>) =>
  `${event.organizationId}:${type}:${event.postId}`;
const stateSchema = z
  .object({
    since: z.iso.datetime(),
    pending: z
      .object({
        until: z.iso.datetime(),
        organizationIds: z.array(id).nonempty(),
        // The last cursor is the resume point; earlier ones detect cycles across polls.
        cursors: z.array(id)
      })
      .optional()
  })
  .refine(({ since, pending }) => !pending || Date.parse(pending.until) > Date.parse(since));

export const postEvents = triggerGroup(spec, {
  key: 'post_events',
  name: 'Post Events',
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    async pollEvents(ctx) {
      const client = new Client(ctx.auth);
      if (client.apiVersion !== 'graphql')
        throw invalid('Post triggers require a current Buffer API key or OAuth connection.');
      if (ctx.input.state === null)
        return { events: [], updatedState: { since: new Date(Date.now()).toISOString() } };
      const { since, pending } = parseWithServiceError(
        stateSchema,
        ctx.input.state,
        'Buffer polling state is invalid.'
      );
      const end = pending?.until ?? new Date(Date.now() - 120_000).toISOString();
      const from = Date.parse(since);
      const until = Date.parse(end);
      if (until <= from) return { events: [] };
      const events = new Map<string, z.infer<typeof eventSchema>>();
      const batch = (updatedState: z.infer<typeof stateSchema>) => ({
        events: [...events].map(([idempotencyKey, payload]) => ({ idempotencyKey, payload })),
        updatedState
      });
      const accessible = new Set((await client.getOrganizations()).map(org => org.id));
      const organizations = pending?.organizationIds ?? [...accessible];
      let remaining = 20;
      for (const [index, organizationId] of organizations.entries()) {
        if (!accessible.has(organizationId)) continue;
        const cursors = new Set(index === 0 ? pending?.cursors : undefined);
        let after = index === 0 ? pending?.cursors.at(-1) : undefined;
        for (;;) {
          if (remaining === 0) {
            return batch({
              since,
              pending: {
                until: end,
                organizationIds: organizations.slice(index),
                cursors: [...cursors]
              }
            });
          }
          remaining--;
          const result = await client.listPostsCreatedBetween(
            organizationId,
            since,
            end,
            after
          );
          for (const { node } of result.edges ?? []) {
            const created = Date.parse(node.createdAt);
            if (created < from || created >= until) continue;
            const { id: postId, ...post } = node;
            const event: z.infer<typeof eventSchema> = {
              type,
              organizationId,
              postId,
              ...post
            };
            events.set(eventKey(event), event);
          }
          if (!result.pageInfo.hasNextPage) break;
          after = result.pageInfo.endCursor;
          if (!after) throw invalid('Buffer returned a missing post cursor.');
          assertNewPageToken(cursors, after, () =>
            invalid('Buffer returned a repeated post cursor.')
          );
        }
      }
      return batch({ since: end });
    }
  })
  .routingMatchers(async ctx => {
    const orgs = await new Client(ctx.auth).getOrganizations();
    return [...new Set(orgs.map(org => org.id))].map(organizationId => ({ organizationId }));
  })
  .build();

export const postCreated = SlateTrigger.create(spec, {
  key: 'post_created',
  name: 'Post Created'
})
  .triggerGroup(postEvents)
  .input(eventSchema)
  .output(outputSchema)
  .eventAttributes(['organizationId', 'postId', 'channelId', 'status'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input: { type, ...output } }) => ({
    type,
    id: eventKey({ type, ...output }),
    output
  }))
  .build();
