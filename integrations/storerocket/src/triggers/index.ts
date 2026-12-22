import { createHash } from 'node:crypto';
import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const pageBudget = 5;
const pageSize = 100;
const id = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const location = z.looseObject({ id });
// The docs show placeholder IDs only, so numbers are accepted and kept as strings.
const rawId = z.union([z.string(), z.number().int()]).transform(String).pipe(id);
const selection = z.object({
  locatorId: id.describe('Choose a StoreRocket locator with Business API access.')
});
const positiveInt = z.number().int().positive();
const locationPage = z.object({
  data: z.array(location.extend({ id: rawId })).max(pageSize),
  meta: z.object({
    current_page: positiveInt,
    last_page: positiveInt,
    total: z.number().int().nonnegative()
  })
});
const locatorList = z.object({
  data: z.array(z.object({ id: rawId, name: z.string().min(1) }))
});
const user = z.object({ data: z.object({ id: rawId }) });
const state = z.object({
  version: z.literal(1),
  locatorId: id,
  revision: z.number().int().nonnegative(),
  digests: z
    .array(z.tuple([id, z.string().regex(/^[a-f0-9]{64}$/)]))
    .max(pageBudget * pageSize)
});
const definitions = [
  ['location.created', 'location_created', 'Location Added'],
  ['location.updated', 'location_updated', 'Location Changed'],
  ['location.removed', 'location_removed', 'Location Removed']
] as const;
const output = z.object({
  eventType: z.enum(definitions.map(entry => entry[0])),
  eventId: z.string(),
  locatorId: id,
  locationId: id,
  location: location.nullable()
});

const canonical = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(canonical);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([key, entry]) => [key, canonical(entry)])
    );
  }
  return value;
};

const changedDuringScan = () =>
  createApiServiceError(
    'The StoreRocket location list changed during the scan. A later poll will retry the same baseline.',
    { reason: 'storerocket_poll_unstable_snapshot' }
  );

const snapshot = async (client: Client, locatorId: string) => {
  const rows = new Map<string, z.infer<typeof location>>();
  let total = 0;
  for (let page = 1; page <= pageBudget; page++) {
    const result = parseWithServiceError(
      locationPage,
      await client.listTriggerLocations(locatorId, page),
      'StoreRocket returned an invalid location page.'
    );
    if (result.meta.last_page > pageBudget || result.meta.total > pageBudget * pageSize) {
      throw createApiServiceError(
        'StoreRocket location triggers support up to 500 locations per locator.',
        {
          reason: 'storerocket_poll_scan_limit'
        }
      );
    }
    if (page === 1) total = result.meta.total;
    if (
      result.meta.current_page !== page ||
      result.meta.total !== total ||
      result.meta.last_page !== Math.max(1, Math.ceil(total / pageSize))
    )
      throw changedDuringScan();
    for (const row of result.data) {
      if (rows.has(row.id)) throw changedDuringScan();
      rows.set(row.id, row);
    }
    if (page === result.meta.last_page) {
      if (rows.size !== total) throw changedDuringScan();
      break;
    }
  }
  const digests = [...rows.keys()].sort().map(key => {
    const hash = createHash('sha256')
      .update(JSON.stringify(canonical(rows.get(key))))
      .digest('hex');
    return [key, hash] as [string, string];
  });
  return { rows, digests };
};

export const locationActivity = triggerGroup(spec, {
  key: 'location_activity',
  name: 'Locator Location Activity',
  eventSchema: output,
  selectionSchema: selection
})
  .selectionOptions({
    locatorId: {
      list: async ({ auth, input }) => {
        if (input.pageToken != null)
          throw createApiServiceError('Invalid StoreRocket locator page.');
        const { data } = parseWithServiceError(
          locatorList,
          await new Client(auth).listTriggerLocators(),
          'StoreRocket returned an invalid locator list.'
        );
        return {
          options: data.map(locator => ({ value: locator.id, label: locator.name })),
          nextPageToken: null
        };
      }
    }
  })
  .routingMatchers(async ({ auth }) => {
    const profile = parseWithServiceError(
      user,
      await new Client(auth).getUserInfo(),
      'StoreRocket returned an invalid user profile.'
    );
    return [{ userId: profile.data.id }];
  })
  .polling({
    intervalSeconds: 900,
    async pollEvents({ auth, input }) {
      const { locatorId } = parseWithServiceError(
        selection,
        input.selection,
        'Choose a StoreRocket locator.'
      );
      const previous =
        input.state == null
          ? null
          : parseWithServiceError(
              state,
              input.state,
              'StoreRocket locator checkpoint is invalid.'
            );
      if (previous && previous.locatorId !== locatorId) {
        throw createApiServiceError(
          'The StoreRocket checkpoint belongs to a different locator.'
        );
      }
      const client = new Client(auth);
      const current = await snapshot(client, locatorId);
      const encoded = JSON.stringify(current.digests);
      if (previous && encoded === JSON.stringify(previous.digests)) return { events: [] };
      // Offset pagination is live. Before emitting differences or establishing a
      // baseline, require two complete scans that agree on IDs and content.
      if (encoded !== JSON.stringify((await snapshot(client, locatorId)).digests)) {
        throw changedDuringScan();
      }
      const revision = (previous?.revision ?? 0) + 1;
      const updatedState = { version: 1, locatorId, revision, digests: current.digests };
      const events: { payload: z.infer<typeof output>; idempotencyKey: string }[] = [];
      if (previous) {
        const old = new Map(previous.digests);
        const add = (
          eventType: z.infer<typeof output>['eventType'],
          locationId: string,
          value: z.infer<typeof location> | null
        ) => {
          const eventId = JSON.stringify([locatorId, revision, eventType, locationId]);
          events.push({
            payload: { eventType, eventId, locatorId, locationId, location: value },
            idempotencyKey: eventId
          });
        };
        for (const [locationId, digest] of current.digests) {
          const value = current.rows.get(locationId);
          if (!value) throw changedDuringScan();
          if (!old.has(locationId)) add('location.created', locationId, value);
          else if (old.get(locationId) !== digest) add('location.updated', locationId, value);
          old.delete(locationId);
        }
        for (const locationId of old.keys()) add('location.removed', locationId, null);
      }
      return { events, updatedState };
    }
  })
  .build();

export const locationTriggers = definitions.map(([type, key, name]) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(locationActivity)
    .input(output)
    .output(output)
    .eventAttributes(['locatorId', 'locationId'])
    .matches(payload => output.safeParse(payload).data?.eventType === type)
    .map(async ({ input }) => ({ type, id: input.eventId, output: input }))
    .build()
);
