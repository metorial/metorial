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
import { Client } from '../lib/client';
import { spec } from '../spec';

const id = z.string().regex(/^\d+$/);
const utc = z.iso.datetime();
const selection = z.object({
  organizationId: id.describe(
    'Eventbrite organization ID. Use get_user with includeOrganizations=true to find it.'
  )
});
const pageRequest = z.union([
  z.strictObject({ continuation: z.string().min(1) }),
  z.strictObject({ page: z.int().positive() })
]);
const pagination = z.object({
  has_more_items: z.boolean(),
  continuation: z.string().nullish(),
  page_number: z.int().positive().optional()
});
const orderPage = z.object({
  pagination,
  orders: z.array(
    z.object({ id, event_id: id, created: utc, changed: utc, status: z.string().min(1) })
  )
});
const eventSchema = z.object({
  id: z.string(),
  organizationId: id,
  orderId: id,
  eventId: id,
  createdAt: utc,
  changedAt: utc,
  status: z.string().min(1)
});
const overlapMs = 5 * 60_000;
const pageLimit = 20;
const seenLimit = 8_000;
const scanTime = z
  .int()
  .nonnegative()
  .refine(value => value % 1000 === 0);
const pendingScan = z.object({
  through: scanTime,
  request: pageRequest,
  recentTokens: z.array(z.string().min(1)).max(pageLimit)
});
const checkpoint = z
  .object({
    organizationId: id,
    enabledAt: scanTime,
    readThrough: scanTime,
    seen: z.array(seenEntrySchema).max(seenLimit),
    pending: pendingScan.optional()
  })
  .refine(
    value =>
      value.enabledAt <= value.readThrough &&
      (!value.pending || value.readThrough <= value.pending.through)
  );

const api = (token?: string) => {
  if (!token?.trim())
    throw createApiServiceError('Connect Eventbrite to watch organization orders.');
  return new Client({ token });
};

const nextPage = (current: z.infer<typeof pageRequest>, page: z.infer<typeof pagination>) => {
  if ('page' in current && page.page_number !== undefined && page.page_number !== current.page)
    throw createApiServiceError('Eventbrite returned an unexpected page number.');
  if (!page.has_more_items) return null;
  if (page.continuation) return { continuation: page.continuation };
  if ('page' in current) return { page: current.page + 1 };
  throw createApiServiceError('Eventbrite did not return the next continuation token.');
};

export const organizationOrders = triggerGroup(spec, {
  key: 'organization_orders',
  name: 'Organization Orders',
  description: 'Watch orders that change in a selected Eventbrite organization.',
  selectionSchema: selection,
  eventSchema
})
  .selectionOptions({
    organizationId: {
      list: async ctx => {
        const request =
          ctx.input.pageToken == null
            ? { page: 1 }
            : parseWithServiceError(
                pageRequest,
                ctx.input.pageToken,
                'Invalid Eventbrite organization page token.'
              );
        const data = parseWithServiceError(
          z.object({
            organizations: z.array(z.object({ id, name: z.string() })),
            pagination: pagination.optional()
          }),
          await api(ctx.auth?.token).getMyOrganizations(request),
          'Eventbrite returned an invalid organization list.'
        );
        const query = ctx.input.query?.trim().toLowerCase();
        const options = new Map<string, { value: string; label: string }>();
        for (const row of data.organizations) {
          if (!query || row.id.includes(query) || row.name.toLowerCase().includes(query))
            options.set(row.id, { value: row.id, label: row.name || row.id });
        }
        const nextPageToken = data.pagination ? nextPage(request, data.pagination) : null;
        if (
          nextPageToken?.continuation &&
          'continuation' in request &&
          nextPageToken.continuation === request.continuation
        )
          throw createApiServiceError(
            'Eventbrite repeated an organization continuation token.'
          );
        return { options: [...options.values()], nextPageToken };
      }
    }
  })
  .routingMatchers(async ctx => {
    if (!ctx.auth?.token) return [];
    const user = parseWithServiceError(
      z.object({ id }),
      await api(ctx.auth.token).getMe(),
      'Eventbrite returned an invalid user identity.'
    );
    return [{ userId: user.id }];
  })
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const { organizationId } = parseWithServiceError(
        selection,
        ctx.input.selection,
        'Select an Eventbrite organization.'
      );
      const client = api(ctx.auth?.token);
      const state =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              checkpoint,
              ctx.input.state,
              'Invalid saved Eventbrite orders checkpoint.'
            );
      const now = Math.floor(Date.now() / 1000) * 1000;
      const previous = state?.organizationId === organizationId ? state : null;
      const enabledAt = previous?.enabledAt ?? now;
      const scanThrough = previous?.pending?.through ?? now;
      if (previous && now < (previous.pending?.through ?? previous.readThrough))
        throw createApiServiceError('The Eventbrite poll clock is behind its saved scan.');
      // Reusing the inclusive filter keeps each continuation tied to its original query.
      const since = previous
        ? Math.max(enabledAt, previous.readThrough - overlapMs)
        : enabledAt;
      const changedSince = new Date(since).toISOString().replace('.000Z', 'Z');
      const read = async (request: z.infer<typeof pageRequest>) =>
        parseWithServiceError(
          orderPage,
          await client.listOrganizationOrders(organizationId, {
            ...request,
            status: 'both',
            changed_since: changedSince
          }),
          'Eventbrite returned an invalid order page.'
        );
      if (!previous) {
        // Check order access before establishing the baseline. No historical scan is needed.
        const first = { page: 1 };
        nextPage(first, (await read(first)).pagination);
        return {
          events: [],
          updatedState: { organizationId, enabledAt, readThrough: now, seen: [] }
        };
      }

      const seen = new Map((previous?.seen ?? []).map(entry => [entry.key, entry]));
      const events: { idempotencyKey: string; payload: z.infer<typeof eventSchema> }[] = [];
      const continuations = new Set(previous.pending?.recentTokens);
      let request: z.infer<typeof pageRequest> | null = previous.pending?.request ?? {
        page: 1
      };
      for (let page = 0; request && page < pageLimit; page++) {
        const result = await read(request);
        for (const row of result.orders) {
          const at = Date.parse(row.changed);
          if (at <= enabledAt || at < since || at > scanThrough) continue;
          const changedAt = new Date(at).toISOString();
          const idempotencyKey = `${organizationId}:${row.id}:${changedAt}`;
          const key = seenEntryKey(idempotencyKey);
          if (seen.has(key)) continue;
          seen.set(key, { key, at });
          events.push({
            idempotencyKey,
            payload: {
              id: idempotencyKey,
              organizationId,
              orderId: row.id,
              eventId: row.event_id,
              createdAt: row.created,
              changedAt,
              status: row.status
            }
          });
        }
        const next = nextPage(request, result.pagination);
        assertNewPageToken(
          continuations,
          next?.continuation && seenEntryKey(next.continuation),
          () => createApiServiceError('Eventbrite repeated an orders continuation token.')
        );
        request = next;
      }
      // Commit observations and the next page together; the time cursor moves only on completion.
      return {
        events,
        updatedState: {
          organizationId,
          enabledAt,
          readThrough: request ? previous.readThrough : scanThrough,
          ...(request && {
            pending: {
              through: scanThrough,
              request,
              recentTokens: [...continuations].slice(-pageLimit)
            }
          }),
          seen: pruneSeenEntries(seen.values(), {
            cutoff: request ? since : Math.max(enabledAt, scanThrough - overlapMs),
            maxEntries: seenLimit,
            onOverflow: dropped =>
              ctx.warn({
                message: 'Eventbrite order deduplication reached its saved limit.',
                reason: 'eventbrite_orders_overlap_limit',
                dropped
              })
          })
        }
      };
    }
  })
  .build();

export const orderChanged = SlateTrigger.create(spec, {
  key: 'order_changed',
  name: 'Order Changed'
})
  .triggerGroup(organizationOrders)
  .input(eventSchema)
  .output(eventSchema)
  .eventAttributes(['organizationId', 'orderId', 'eventId', 'status'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ctx => ({ type: 'order.changed', id: ctx.input.id, output: ctx.input }))
  .build();
