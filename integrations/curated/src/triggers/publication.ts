import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { publicationIdSchema } from '../lib/schemas';
import { spec } from '../spec';

// Saved state holds at most this many IDs, and one poll reads at most this many rows.
let maxWatched = 100_000;
let maxRows = 300_000;
// Sorted numeric IDs stored as base-36 gaps, so 100,000 IDs stay a few hundred kilobytes.
let packIds = (ids: number[]) =>
  ids.map((id, i) => (id - (ids[i - 1] ?? 0)).toString(36)).join(',');
let unpackIds = (packed: string) => {
  let last = 0;
  return packed
    ? packed.split(',').map(gap => String((last += Number.parseInt(gap, 36))))
    : [];
};
let selectionSchema = z.object({
  publicationId: publicationIdSchema.regex(/^[1-9][0-9]{0,15}$/)
});
let publicationEvent = z.object({
  publicationId: z.string(),
  resourceId: z.string(),
  observedAt: z.iso.datetime()
});
let issueEvent = publicationEvent.extend({
  number: z.number().int().positive(),
  title: z.string(),
  summary: z.string(),
  url: z.string(),
  publishedAt: z.iso.datetime({ offset: true })
});
let audienceEvent = publicationEvent.extend({
  email: z.string(),
  recordedAt: z.string().nullable()
});
let linkEvent = publicationEvent.extend({
  observationRevision: z
    .number()
    .int()
    .positive()
    .optional()
    .describe('Snapshot revision at which the link entered collected items.'),
  title: z.string(),
  url: z.string(),
  category: z.string().nullable(),
  createdAt: z.string().nullable()
});
let checkpoint = z.object({
  publicationId: z.string(),
  group: z.string(),
  ids: z.string().regex(/^[0-9a-z,]*$/),
  floor: z.number().int().nonnegative().default(0),
  // Rows absent from the latest read, kept once in case paging shifted past them.
  missed: z
    .string()
    .regex(/^[0-9a-z,]*$/)
    .default(''),
  revision: z.number().int().nonnegative().default(0)
});
type Page<T> = {
  items: T[];
  page?: number | null;
  total_pages?: number | null;
  total_results?: number | null;
};

let unstableList = () =>
  createApiServiceError('The Curated list changed while it was being read. Try again.');

let readPages = async <T>(
  size: number,
  read: (params: { page: number; perPage: number }) => Promise<Page<T>>,
  getId: (row: T) => number
) => {
  let items = new Map<number, T>();
  // Lists change while they are read, so shifted totals and repeated rows are expected.
  for (let page = 1; items.size < maxRows; page++) {
    let response = await read({ page, perPage: size });
    if (response.page != null && response.page !== page) throw unstableList();
    let totalPages = response.total_pages;
    if (
      response.items.length > size ||
      (totalPages != null && page < totalPages && response.items.length === 0)
    ) {
      throw unstableList();
    }
    let before = items.size;
    for (let item of response.items) items.set(getId(item), item);
    if (totalPages == null ? response.items.length < size : page >= totalPages) break;
    // A full page with nothing new means paging is not advancing.
    if (items.size === before) throw unstableList();
  }
  return [...items.values()];
};

let eventId = (type: string, value: z.infer<typeof publicationEvent>) =>
  `${type}:${value.publicationId}:${value.resourceId}`;

let makeTrigger = <T extends z.infer<typeof publicationEvent>>(
  key: string,
  groupKey: string,
  type: string,
  name: string,
  description: string,
  schema: z.ZodType<T>,
  read: (
    client: Client,
    publicationId: string,
    observedAt: string,
    revision: number
  ) => Promise<T[]>,
  identify: (value: T) => string = value => eventId(type, value)
) => {
  let group = triggerGroup(spec, { key: groupKey, name, eventSchema: schema, selectionSchema })
    .selectionOptions({
      publicationId: {
        list: async ({ input, auth }) => {
          if (input.pageToken != null) {
            throw createApiServiceError(
              'Curated publication discovery does not support page tokens.'
            );
          }
          let query = input.query?.trim().toLowerCase();
          let publications = await new Client(auth).listPublications();
          return {
            options: publications
              .filter(
                ({ name, key }) =>
                  !query ||
                  name.toLowerCase().includes(query) ||
                  key.toLowerCase().includes(query)
              )
              .map(({ id, name }) => ({ value: String(id), label: name })),
            nextPageToken: null
          };
        }
      }
    })
    .polling({
      intervalSeconds: 900,
      pollEvents: async ctx => {
        let { publicationId } = parseWithServiceError(
          selectionSchema,
          ctx.input.selection,
          'Select an authorized Curated publication.'
        );
        let previous =
          ctx.input.state == null
            ? null
            : parseWithServiceError(
                checkpoint,
                ctx.input.state,
                'The saved Curated checkpoint is invalid.'
              );
        if (
          previous &&
          (previous.publicationId !== publicationId || previous.group !== groupKey)
        ) {
          throw createApiServiceError(
            'The saved Curated checkpoint does not match the selected publication and source.'
          );
        }
        let oldIds = new Set(unpackIds(previous?.ids ?? ''));
        let revision = (previous?.revision ?? 0) + 1;
        let fresh = await read(
          new Client(ctx.auth),
          publicationId,
          new Date().toISOString(),
          revision
        );
        if (fresh.length >= maxRows) {
          ctx.warn({
            message: 'Curated list is too large to read in one poll; it was cut short.',
            publicationId,
            source: groupKey,
            records: fresh.length
          });
        }
        let ids = new Set<string>();
        let events: { payload: T; idempotencyKey: string }[] = [];
        for (let payload of fresh) {
          if (ids.has(payload.resourceId)) continue;
          ids.add(payload.resourceId);
          if (
            previous &&
            !oldIds.has(payload.resourceId) &&
            Number(payload.resourceId) > previous.floor
          ) {
            events.push({ payload, idempotencyKey: identify(payload) });
          }
        }
        // Collected links are read in one request and may legitimately re-enter.
        let skipped = new Set(unpackIds(previous?.missed ?? ''));
        let missed =
          groupKey === 'collected_links'
            ? []
            : [...oldIds].filter(id => !ids.has(id) && !skipped.has(id));
        let watched = [...ids, ...missed].map(Number).sort((a, b) => a - b);
        let floor = 0;
        if (watched.length > maxWatched) {
          floor = watched[watched.length - maxWatched - 1] ?? 0;
          watched = watched.slice(-maxWatched);
          ctx.warn({
            message:
              'Curated list is very large; only the newest 100,000 record IDs are watched.',
            publicationId,
            source: groupKey,
            records: ids.size
          });
        }
        return {
          events,
          updatedState: {
            publicationId,
            group: groupKey,
            ids: packIds(watched),
            floor,
            missed: packIds(missed.map(Number).sort((a, b) => a - b)),
            revision
          }
        };
      }
    })
    .routingMatchers(async ({ auth }) =>
      (await new Client(auth).listPublications()).map(({ id }) => ({
        publicationId: String(id)
      }))
    )
    .build();

  let trigger = SlateTrigger.create(spec, { key, name, description })
    .triggerGroup(group)
    .input(schema)
    .output(schema)
    .eventAttributes(['publicationId', 'resourceId'])
    .matches(payload => schema.safeParse(payload).success)
    .map(async ({ input }) => ({ type, id: identify(input), output: input }))
    .build();
  return { group, trigger };
};

let issue = makeTrigger(
  'issue_published',
  'published_issues',
  'issue.published',
  'Issue Published',
  'Triggers when a newsletter issue appears in the selected publication’s published issues.',
  issueEvent,
  async (client, publicationId, observedAt) => {
    let issues = await readPages(
      250,
      async params => {
        let page = await client.listIssues(publicationId, { ...params, state: 'published' });
        return { ...page, items: page.issues ?? page.data ?? [] };
      },
      row => row.number
    );
    return issues.map(row =>
      parseWithServiceError(
        issueEvent,
        {
          publicationId,
          resourceId: String(row.number),
          observedAt,
          number: row.number,
          title: row.title,
          summary: row.summary,
          url: row.url,
          publishedAt: row.published_at
        },
        'Curated returned a published issue without its documented issue details.'
      )
    );
  }
);

let audience = (unsubscribed: boolean) =>
  makeTrigger(
    unsubscribed ? 'email_unsubscribed' : 'email_subscribed',
    unsubscribed ? 'email_unsubscribers' : 'email_subscribers',
    unsubscribed ? 'email.unsubscribed' : 'email.subscribed',
    unsubscribed ? 'Email Unsubscribed' : 'Email Subscribed',
    unsubscribed
      ? 'Triggers when an email address appears on the unsubscriber list.'
      : 'Triggers when an email address appears on the subscriber list.',
    audienceEvent,
    async (client, publicationId, observedAt) => {
      let subscribers = await readPages(
        500,
        async params => {
          if (unsubscribed) {
            let page = await client.listUnsubscribers(publicationId, params);
            return { ...page, items: page.unsubscribers ?? page.data ?? [] };
          }
          let page = await client.listSubscribers(publicationId, params);
          return { ...page, items: page.subscribers ?? page.data ?? [] };
        },
        row => row.id
      );
      return subscribers.map(row => ({
        publicationId,
        resourceId: String(row.id),
        observedAt,
        email: row.email,
        recordedAt: row.created_at ?? null
      }));
    }
  );

let link = makeTrigger<z.infer<typeof linkEvent>>(
  'link_collected',
  'collected_links',
  'link.collected',
  'Link Collected',
  'Triggers when a link appears in collected items, including links moved back from a draft issue.',
  linkEvent,
  async (client, publicationId, observedAt, observationRevision) =>
    (await client.listLinks(publicationId)).map(row => ({
      publicationId,
      resourceId: String(row.id),
      observedAt,
      observationRevision,
      title: row.title,
      url: row.url,
      category: row.category ?? null,
      createdAt: row.created_at ?? null
    })),
  value => {
    let id = eventId('link.collected', value);
    return value.observationRevision === undefined ? id : `${id}:${value.observationRevision}`;
  }
);

let sources = [issue, audience(false), audience(true), link];
export let publicationGroups = sources.map(source => source.group);
export let publicationTriggers = sources.map(source => source.trigger);
