import { ServiceError } from '@lowerdeck/error';
import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { QUERY_DEADLINE, RoamClient } from '../lib/client';
import { spec } from '../spec';

const DAY = 86_400_000;
const time = z.number().int().min(0).max(8_640_000_000_000_000);
const checkpoint = z.object({
  graphName: z.string().min(1),
  from: time,
  narrowedUntil: time.optional()
});
const rows = z.array(z.tuple([z.string().min(1), z.string(), time]));
const kind = z.enum(['page.created', 'page.edited']);
const output = z.object({
  graphName: z.string().min(1),
  pageUid: z.string().min(1),
  title: z.string(),
  observedAt: z.iso.datetime()
});
const eventSchema = output.extend({ event: kind });

// The vendor SDK types query arguments as strings. Embed only validated
// integer timestamps as EDN numbers, and start with page entities so creation
// times on content blocks are excluded. This never interpolates graph data.
const createdQuery = (from: number, until: number) => `[:find ?uid ?title ?at :where
 [?p :node/title ?title] [?p :create/time ?at]
 [(>= ?at ${from})] [(< ?at ${until})] [?p :block/uid ?uid]]`;
const editedQuery = (from: number, until: number) => `[:find ?uid ?title ?at :where
 [?p :node/title ?title] [?p :page/edit-time ?at]
 [(>= ?at ${from})] [(< ?at ${until})] [?p :block/uid ?uid]
 [?p :create/time ?created] [(> ?at ?created)]]`;
const eventId = (value: z.infer<typeof eventSchema>) =>
  JSON.stringify([value.graphName, value.pageUid, value.event, value.observedAt]);

export const pageEvents = triggerGroup(spec, {
  key: 'pages',
  name: 'Graph Page Changes',
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const { graphName } = ctx.config;
      const client = new RoamClient({ graphName, token: ctx.auth.token });
      if (ctx.input.state === null)
        return { events: [], updatedState: { graphName, from: Date.now() } };
      const saved = parseWithServiceError(
        checkpoint,
        ctx.input.state,
        'The Roam page checkpoint is invalid.'
      );
      if (saved.graphName !== graphName)
        throw createApiServiceError('The Roam graph no longer matches the saved checkpoint.');
      const { from, narrowedUntil } = saved;
      if (narrowedUntil !== undefined && (narrowedUntil <= from || narrowedUntil > from + DAY))
        throw createApiServiceError('The Roam page checkpoint window is invalid.');
      let until = narrowedUntil ?? Math.min(Date.now() - 120_000, from + DAY);
      if (until <= from) return { events: [] };
      for (let attempt = 0; attempt < 5; attempt++) {
        const events = new Map<
          string,
          { payload: z.infer<typeof eventSchema>; idempotencyKey: string }
        >();
        let overflow = false;
        const queries = [
          ['page.created', createdQuery],
          ['page.edited', editedQuery]
        ] as const;
        for (const [event, query] of queries) {
          let raw: unknown;
          try {
            raw = await client.query(query(from, until));
          } catch (error) {
            if (
              !(error instanceof ServiceError) ||
              error.data.reason !== QUERY_DEADLINE ||
              until - from <= 1
            )
              throw error;
            // A deadline already cost 20 seconds. Retry a narrower window on
            // the next poll and discard any rows from this incomplete attempt.
            ctx.warn('roam_page_poll_window_narrowed');
            return {
              events: [],
              updatedState: {
                graphName,
                from,
                narrowedUntil: from + Math.floor((until - from) / 2)
              }
            };
          }
          const result = parseWithServiceError(
            rows,
            raw,
            'Roam returned invalid page change rows.'
          );
          if (result.length + events.size > 200) {
            overflow = true;
            break;
          }
          for (const [pageUid, title, observed] of result) {
            if (observed < from || observed >= until)
              throw createApiServiceError(
                'Roam returned a page timestamp outside the poll window.'
              );
            const payload = {
              graphName,
              pageUid,
              title,
              observedAt: new Date(observed).toISOString(),
              event
            };
            const id = eventId(payload);
            events.set(id, { payload, idempotencyKey: id });
          }
        }
        if (!overflow)
          return { events: [...events.values()], updatedState: { graphName, from: until } };
        if (until - from === 1)
          throw createApiServiceError('Too many Roam page changes share a single timestamp.', {
            reason: 'roam_page_poll_window_limit'
          });
        until = from + Math.floor((until - from) / 2);
      }
      ctx.warn('roam_page_poll_window_narrowed');
      return { events: [], updatedState: { graphName, from, narrowedUntil: until } };
    }
  })
  .routingMatchers(async ctx => [{ graphName: ctx.config.graphName }])
  .build();

const families = [
  ['page_created', 'Page Created', 'page.created'],
  ['page_edited', 'Page Edited', 'page.edited']
] as const;

export const roamTriggers = families.map(([key, name, event]) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(pageEvents)
    .input(eventSchema)
    .output(output)
    .eventAttributes(['graphName', 'pageUid'])
    .matches(payload => {
      const parsed = eventSchema.safeParse(payload);
      return parsed.success && parsed.data.event === event;
    })
    .map(async ({ input: { event, ...output } }) => ({
      type: event,
      id: eventId({ event, ...output }),
      output
    }))
    .build()
);
