import { assertNewPageToken, SlateTrigger, triggerGroup } from 'slates';
import { z } from 'zod';
import { Client, invalid } from '../lib/client';
import { spec } from '../spec';

const hour = 3_600_000;
const id = z.string().regex(/^[1-9]\d*$/);
const sourceId = z.union([id, z.number().int().safe().positive()]).transform(String);
const ms = z.number().int().nonnegative().max(8_640_000_000_000_000);
const name = z.string().trim().min(1);
const customers = z.array(z.object({ customer_id: sourceId, name }));
const groups = z.array(z.object({ group_id: sourceId, name }));
const profiles = z.array(
  z.object({ customer_profile_id: sourceId, groups: z.array(sourceId) })
);
const selection = z.object({
  customerId: id.describe('Customer ID from list_customers.').meta({ title: 'Customer' }),
  groupId: id
    .describe('Sprout group ID from get_metadata (groups) for the selected customer.')
    .meta({ title: 'Group' })
});
const checkpoint = selection.extend({
  from: ms,
  pending: z
    .object({ until: ms, cursors: z.array(z.string().min(1)).min(1).max(100) })
    .optional()
});
const output = z.object({
  customerId: id,
  groupId: id,
  messageId: z.string().regex(/^\S+$/),
  publishingPostId: id,
  createdAt: z.string().datetime({ offset: true }),
  network: z.string().min(1).optional(),
  permalink: z.string().min(1).optional()
});
const envelope = z.object({
  data: z.array(z.record(z.string(), z.unknown())).max(100),
  paging: z.object({ next_cursor: z.string().min(1) }).optional()
});
type Event = z.infer<typeof output>;
const eventKey = (event: Event) => JSON.stringify([event.customerId, event.messageId]);
const queryTime = (at: number) => new Date(at).toISOString().slice(0, 19);

const namedOptions = (options: { value: string; label: string }[], query: string | null) => {
  const search = query?.trim().toLowerCase();
  return {
    options: options.filter(
      ({ value, label }) =>
        !search || value.includes(search) || label.toLowerCase().includes(search)
    ),
    nextPageToken: null
  };
};

const groupProfiles = async (client: Client, groupId: string) => {
  const parsed = profiles.safeParse((await client.getCustomerProfiles()).data);
  if (!parsed.success)
    throw invalid('Sprout Social returned invalid customer profile identities.');
  return new Set(
    parsed.data.filter(row => row.groups.includes(groupId)).map(row => row.customer_profile_id)
  );
};

export const publishing = triggerGroup(spec, {
  key: 'publishing',
  name: 'Published Calendar Posts',
  eventSchema: output,
  selectionSchema: selection
})
  .selectionOptions({
    customerId: {
      list: async ctx => {
        if (ctx.input.pageToken !== null)
          throw invalid('Sprout customer discovery does not use a page token.');
        const parsed = customers.safeParse((await new Client(ctx.auth).listCustomers()).data);
        if (!parsed.success)
          throw invalid('Sprout Social returned invalid customer identities.');
        return namedOptions(
          parsed.data.map(row => ({ value: row.customer_id, label: row.name })),
          ctx.input.query
        );
      }
    },
    groupId: {
      list: async ctx => {
        if (ctx.input.pageToken !== null)
          throw invalid('Sprout group discovery does not use a page token.');
        const customer = id.safeParse(ctx.input.selection.customerId);
        if (!customer.success) return { options: [], nextPageToken: null };
        const client = new Client({ ...ctx.auth, customerId: customer.data });
        const parsed = groups.safeParse((await client.getGroups()).data);
        if (!parsed.success) throw invalid('Sprout Social returned invalid group identities.');
        return namedOptions(
          parsed.data.map(row => ({ value: row.group_id, label: row.name })),
          ctx.input.query
        );
      }
    }
  })
  .routingMatchers(async ctx => {
    const parsed = customers.safeParse((await new Client(ctx.auth).listCustomers()).data);
    if (!parsed.success) throw invalid('Sprout Social returned invalid customer identities.');
    return parsed.data.map(row => ({ customerId: row.customer_id }));
  })
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const selected = selection.safeParse(ctx.input.selection);
      if (!selected.success) throw invalid('Select a Sprout customer and one of its groups.');
      const { customerId, groupId } = selected.data;
      const now = Math.floor(Date.now() / 1000) * 1000;
      if (ctx.input.state === null)
        return { events: [], updatedState: { ...selected.data, from: now } };
      const state = checkpoint.safeParse(ctx.input.state);
      if (
        !state.success ||
        state.data.customerId !== customerId ||
        state.data.groupId !== groupId
      )
        throw invalid(
          'The publishing checkpoint does not match the selected customer and group.'
        );
      const { from, pending } = state.data;
      const until = pending?.until ?? Math.min(now - hour, from + hour);
      if (pending && (until <= from || until > from + hour))
        throw invalid('The Sprout publishing continuation has an invalid time range.');
      if (until <= from) return { events: [] };
      const client = new Client({ ...ctx.auth, customerId });
      const cursors = new Set(pending?.cursors);
      let pageCursor = pending?.cursors.at(-1);
      // The messages endpoint requires a profile filter alongside the group.
      const profileIds = await groupProfiles(client, groupId);
      if (profileIds.size > 100)
        throw invalid('The selected Sprout group has more than 100 profiles.');
      if (profileIds.size === 0)
        return { events: [], updatedState: { ...selected.data, from: until } };
      const events = new Map<string, Event>();
      for (let i = 0; i < 4; i++) {
        const page = envelope.safeParse(
          await client.getMessages({
            filters: [
              `group_id.eq(${groupId})`,
              `customer_profile_id.eq(${[...profileIds].join(', ')})`,
              `created_time.in(${queryTime(from)}..${queryTime(until)})`
            ],
            fields: [
              'guid',
              'publishing_post_id',
              'created_time',
              'customer_profile_id',
              'network',
              'perma_link'
            ],
            timezone: 'UTC',
            sort: ['created_time:asc'],
            limit: 100,
            pageCursor
          })
        );
        if (!page.success) throw invalid('Sprout Social returned an invalid messages page.');
        for (const row of page.data.data) {
          if (row.publishing_post_id == null) continue;
          const postId = sourceId.safeParse(row.publishing_post_id);
          const parsed = output.safeParse({
            customerId,
            groupId,
            messageId: row.guid,
            publishingPostId: postId.success ? postId.data : undefined,
            createdAt: row.created_time,
            network: row.network ?? undefined,
            permalink: row.perma_link || undefined
          });
          if (!parsed.success)
            throw invalid('Sprout Social returned invalid calendar post metadata.');
          const at = Date.parse(parsed.data.createdAt);
          if (at < from || at >= until) continue;
          // Messages expose profile identity, but not the group ID used to filter the request.
          if (row.customer_profile_id != null) {
            const profileId = sourceId.safeParse(row.customer_profile_id);
            if (!profileId.success)
              throw invalid('Sprout Social returned an invalid message profile identity.');
            if (!profileIds.has(profileId.data))
              throw invalid(
                'The published message profile does not belong to the selected Sprout group.'
              );
          }
          events.set(eventKey(parsed.data), parsed.data);
        }
        pageCursor = page.data.paging?.next_cursor;
        if (!pageCursor) break;
        assertNewPageToken(cursors, pageCursor, () =>
          invalid('Sprout Social repeated a messages cursor.')
        );
        if (cursors.size > 100)
          throw invalid('Sprout Social exceeded the messages pagination limit.');
      }
      return {
        events: [...events].map(([idempotencyKey, payload]) => ({ idempotencyKey, payload })),
        updatedState: pageCursor
          ? { ...selected.data, from, pending: { until, cursors: [...cursors] } }
          : { ...selected.data, from: until }
      };
    }
  })
  .build();

export const postPublished = SlateTrigger.create(spec, {
  key: 'post_published',
  name: 'Sprout Calendar Post Published'
})
  .triggerGroup(publishing)
  .input(output)
  .output(output)
  .eventAttributes(['customerId', 'groupId', 'messageId', 'publishingPostId', 'network'])
  .matches(payload => output.safeParse(payload).success)
  .map(async ({ input }) => ({ type: 'post.published', id: eventKey(input), output: input }))
  .build();
