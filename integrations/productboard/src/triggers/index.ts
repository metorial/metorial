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
import { Client } from '../lib/client';
import { spec } from '../spec';

let overlap = 15 * 60 * 1000;
let catchUp = 60 * 60 * 1000;
let maxPages = 100;
let timestamp = z.iso.datetime({ offset: true });
let workspaceDomain = z.string().min(1);
let stateSchema = z.object({
  workspaceDomain,
  startedAt: z.number().int(),
  through: z.number().int(),
  seen: z.array(seenEntrySchema)
});
let featureSchema = z.object({
  id: z.uuid(),
  type: z.literal('feature'),
  fields: z.object({ name: z.string().nullish() }).optional(),
  links: z.object({ self: z.url().nullish(), html: z.url().nullish() }).optional(),
  createdAt: timestamp,
  updatedAt: timestamp
});
let pageSchema = z.object({
  data: z.array(featureSchema),
  links: z.object({ next: z.string().min(1).nullish() }).optional()
});
let outputSchema = z.object({
  featureId: featureSchema.shape.id,
  workspaceDomain,
  name: z.string().optional(),
  targetUrl: z.url().optional(),
  createdAt: timestamp,
  updatedAt: timestamp
});
let eventSchema = outputSchema.extend({
  id: z.string(),
  type: z.enum(['feature.created', 'feature.updated'])
});

// Keep the provider's sub-millisecond precision for comparisons and stable IDs.
let normalizeTime = (value: string) => {
  let suffix = value.match(/\.(\d+)(?:Z|[+-]\d{2}:\d{2})$/)?.[1]?.slice(3, 9) ?? '';
  return `${new Date(Date.parse(value)).toISOString().slice(0, -1)}${suffix.padEnd(6, '0')}Z`;
};

let getWorkspace = async (auth: { token: string; authenticationMethod?: string }) => {
  if (auth.authenticationMethod === 'api_token') {
    throw createApiServiceError(
      'Feature events require Productboard OAuth workspace identity.'
    );
  }
  let client = new Client(auth);
  let profile = await client.getCurrentUser();
  if (!profile.scopes.includes('entities:read') || !profile.workspace.domain) {
    throw createApiServiceError('Reconnect Productboard with OAuth access to read entities.');
  }
  return { client, domain: profile.workspace.domain };
};

let getCursor = (link: string) => {
  let options = { reason: 'productboard_invalid_search_pagination' };
  let url: URL;
  try {
    url = new URL(link, 'https://api.productboard.com/v2/entities/search');
  } catch {
    throw createApiServiceError('Productboard returned an invalid search link.', options);
  }
  // The documented list envelope can link to /entities even for a POST search.
  // Extract only the cursor and repeat the original search body on the fixed endpoint.
  let cursors = url.searchParams.getAll('pageCursor');
  if (
    url.origin !== 'https://api.productboard.com' ||
    !['/v2/entities', '/v2/entities/search'].includes(url.pathname) ||
    url.username ||
    url.password ||
    url.hash ||
    cursors.length !== 1 ||
    !cursors[0]
  ) {
    throw createApiServiceError('Productboard returned an unexpected search link.', options);
  }
  return cursors[0];
};

export let featureEvents = triggerGroup(spec, {
  key: 'feature_events',
  name: 'Feature Events',
  description: 'Feature changes in a workspace connected with OAuth.',
  eventSchema
})
  .routingMatchers(async ctx => [{ workspaceDomain: (await getWorkspace(ctx.auth)).domain }])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      let { client, domain } = await getWorkspace(ctx.auth);
      let now = Date.now();
      if (ctx.input.state === null) {
        return {
          events: [],
          updatedState: { workspaceDomain: domain, startedAt: now, through: now, seen: [] }
        };
      }
      let state = parseWithServiceError(
        stateSchema,
        ctx.input.state,
        'The saved Productboard feature checkpoint is invalid.'
      );
      if (state.workspaceDomain !== domain) {
        throw createApiServiceError(
          'The Productboard OAuth connection no longer matches the saved workspace.'
        );
      }
      if (now <= state.through) return { events: [] };
      let cutoff = Math.max(state.startedAt, state.through - overlap);
      let until = Math.min(now, state.through + catchUp);
      let from = new Date(cutoff).toISOString();
      let to = new Date(until).toISOString();
      let first = normalizeTime(new Date(state.startedAt).toISOString());
      let lower = normalizeTime(from);
      let upper = normalizeTime(to);
      let seen = new Map(state.seen.map(entry => [entry.key, entry]));
      let events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      for (let field of ['createdAt', 'updatedAt'] as const) {
        let visited = new Set<string>();
        let cursor: string | undefined;
        const type = field === 'createdAt' ? 'feature.created' : 'feature.updated';
        for (let page = 0; page < maxPages; page++) {
          let response = parseWithServiceError(
            pageSchema,
            await client.searchFeaturesByTimestamp(field, from, to, cursor),
            'Productboard returned an invalid feature search response.'
          );
          for (let feature of response.data) {
            let stamp = normalizeTime(feature[field]);
            if (stamp < lower || stamp <= first || stamp > upper) continue;
            if (field === 'updatedAt' && stamp <= normalizeTime(feature.createdAt)) continue;
            let id = `${type}:${feature.id}:${stamp}`;
            if (seen.has(id)) continue;
            seen.set(id, { key: id, at: Date.parse(feature[field]) });
            events.push({
              idempotencyKey: id,
              payload: {
                id,
                type,
                featureId: feature.id,
                workspaceDomain: domain,
                name: feature.fields?.name ?? undefined,
                targetUrl: feature.links?.html ?? feature.links?.self ?? undefined,
                createdAt: feature.createdAt,
                updatedAt: feature.updatedAt
              }
            });
          }
          if (!response.links?.next) break;
          if (page === maxPages - 1) {
            ctx.warn('productboard_feature_poll_page_limit');
            throw createApiServiceError(
              'The Productboard feature search exceeded its polling page limit.'
            );
          }
          cursor = getCursor(response.links.next);
          assertNewPageToken(visited, cursor, () =>
            createApiServiceError('Productboard repeated a feature search cursor.')
          );
        }
      }
      return {
        events,
        updatedState: {
          ...state,
          through: until,
          seen: pruneSeenEntries(seen.values(), {
            cutoff: until - overlap,
            maxEntries: 4000,
            onOverflow: () => ctx.warn('productboard_feature_dedup_limit')
          })
        }
      };
    }
  })
  .build();

let featureTrigger = (
  key: 'feature_created' | 'feature_updated',
  name: string,
  type: 'feature.created' | 'feature.updated'
) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(featureEvents)
    .input(eventSchema)
    .output(outputSchema)
    .eventAttributes(['featureId', 'workspaceDomain'])
    .matches(payload => {
      let event = eventSchema.safeParse(payload);
      return event.success && event.data.type === type;
    })
    .map(async ({ input: { id, type, ...output } }) => ({ id, type, output }))
    .build();

export let featureCreated = featureTrigger(
  'feature_created',
  'Feature Created',
  'feature.created'
);
export let featureUpdated = featureTrigger(
  'feature_updated',
  'Feature Updated',
  'feature.updated'
);
