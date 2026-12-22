import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { NotionClient } from '../lib/client';
import { extractNotionPageId, requireNotionPageId } from '../lib/id';
import { spec } from '../spec';

const uuidSchema = z.guid();
const timestampSchema = z.iso.datetime({ offset: true });

const checkpointSchema = z.object({
  pageId: uuidSchema,
  lastEditedAt: timestampSchema,
  inTrash: z.boolean()
});

const eventSchema = checkpointSchema.extend({
  pageUrl: z.url(),
  lastEditedById: uuidSchema
});

const pageSchema = z
  .object({
    object: z.literal('page'),
    id: uuidSchema,
    last_edited_time: timestampSchema,
    last_edited_by: z.object({ id: uuidSchema }),
    url: z.url(),
    archived: z.boolean().optional(),
    in_trash: z.boolean().optional()
  })
  .refine(page => page.in_trash !== undefined || page.archived !== undefined);

const eventId = ({ pageId, lastEditedAt, inTrash }: z.infer<typeof checkpointSchema>) =>
  JSON.stringify([pageId, Date.parse(lastEditedAt), inTrash]);

export const pageUpdateEvents = triggerGroup(spec, {
  key: 'page_update_events',
  name: 'Page Update Events',
  description: 'Watch the latest edit timestamp and trash status of one shared Notion page.',
  selectionSchema: z.object({
    page: z
      .string()
      .max(2048)
      .refine(value => extractNotionPageId(value) !== null)
      .describe(
        'A shared Notion page URL or page ID. Use Search with the page filter to find its ID.'
      )
      .meta({ title: 'Page' })
  }),
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const selectedPage = ctx.input.selection?.page;
      if (typeof selectedPage !== 'string')
        throw createApiServiceError('Select a Notion page.');
      const pageId = requireNotionPageId(selectedPage);
      const previous =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              checkpointSchema,
              ctx.input.state,
              'Invalid Notion page checkpoint.'
            );
      const client = new NotionClient({ token: ctx.auth.token });
      const page = parseWithServiceError(
        pageSchema,
        await client.getPage(pageId),
        'Notion returned invalid page edit metadata.'
      );
      if (page.id.toLowerCase() !== pageId) {
        throw createApiServiceError('Notion returned an unexpected page ID.');
      }

      const next = {
        pageId,
        lastEditedAt: page.last_edited_time,
        inTrash: page.in_trash ?? page.archived ?? false
      };
      if (!previous || previous.pageId !== pageId) return { events: [], updatedState: next };
      if (
        Date.parse(next.lastEditedAt) < Date.parse(previous.lastEditedAt) ||
        eventId(next) === eventId(previous)
      ) {
        return { events: [] };
      }
      return {
        events: [
          {
            idempotencyKey: eventId(next),
            payload: { ...next, pageUrl: page.url, lastEditedById: page.last_edited_by.id }
          }
        ],
        updatedState: next
      };
    }
  })
  .routingMatchers(async ctx => {
    const client = new NotionClient({ token: ctx.auth.token });
    const botId =
      ctx.auth.botId ??
      parseWithServiceError(
        z.object({ id: uuidSchema }),
        await client.getMe(),
        'Notion returned an invalid connection identity.'
      ).id;
    return [{ botId: botId.toLowerCase() }];
  })
  .build();

export const pageUpdated = SlateTrigger.create(spec, {
  key: 'page_updated',
  name: 'Page Updated',
  description:
    'Reports when Notion shows a newer edit or a different trash status for the selected page.'
})
  .triggerGroup(pageUpdateEvents)
  .input(eventSchema)
  .output(eventSchema)
  .eventAttributes(['pageId', 'inTrash'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ctx => ({ type: 'page.updated', id: eventId(ctx.input), output: ctx.input }))
  .build();
