import { createHash } from 'node:crypto';
import {
  assertNewPageToken,
  createApiServiceError,
  getUpstreamErrorStatus,
  parseWithServiceError,
  SlateTrigger,
  seenEntryKey,
  seenEntrySchema,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const intervalSeconds = 900;
const pageSize = 100;
const maxPages = 10;
const maxSeen = pageSize * maxPages;
const maxCursorHistory = 32;
const overlap = 120_000;
const visibilityDelay = 60_000;
const millis = z.number().int().nonnegative();
const id = z.string().min(1).max(256);
// https://api.chatbotkit.com/api/v1/spec — listEventLogs and InstanceListProps
const event = z.object({
  id,
  type: z.string().min(1).max(256),
  createdAt: millis,
  updatedAt: millis,
  conversationId: id.optional(),
  botId: id.optional(),
  contactId: id.optional(),
  taskId: id.optional(),
  datasetId: id.optional(),
  recordId: id.optional(),
  blueprintId: id.optional(),
  skillsetId: id.optional(),
  abilityId: id.optional(),
  fileId: id.optional(),
  secretId: id.optional(),
  portalId: id.optional(),
  widgetIntegrationId: id.optional(),
  slackIntegrationId: id.optional(),
  discordIntegrationId: id.optional(),
  microsoftteamsIntegrationId: id.optional(),
  googlechatIntegrationId: id.optional(),
  whatsappIntegrationId: id.optional(),
  messengerIntegrationId: id.optional(),
  telegramIntegrationId: id.optional(),
  twilioIntegrationId: id.optional(),
  emailIntegrationId: id.optional(),
  sitemapIntegrationId: id.optional(),
  notionIntegrationId: id.optional(),
  triggerIntegrationId: id.optional(),
  supportIntegrationId: id.optional(),
  extractIntegrationId: id.optional(),
  mcpserverIntegrationId: id.optional(),
  chatIntegrationId: id.optional(),
  webhookId: id.optional()
});
const page = z.object({
  items: z.array(event).max(pageSize),
  cursor: z.string().nullish()
});
const recentIds = z.array(seenEntrySchema).max(maxSeen);
const digest = z.string().length(64);
const state = z.object({
  source: digest,
  startedAt: millis,
  through: millis,
  overlapFrom: millis.optional(),
  seen: recentIds,
  pending: z
    .object({
      until: millis,
      cursor: z.string().min(1),
      cursorHistory: z.array(seenEntrySchema.shape.key).max(maxCursorHistory),
      lastAt: millis.nullable(),
      boundaryIds: z.array(seenEntrySchema.shape.key).max(maxSeen),
      overlapFrom: millis,
      seen: recentIds
    })
    .optional()
});
const sourceId = (token: string, user?: string) =>
  createHash('sha256')
    .update(JSON.stringify([token, user ?? null]))
    .digest('hex');
const output = event
  .omit({ id: true, type: true })
  .extend({ eventId: id, eventType: event.shape.type });
const asOutput = ({ id, type, ...rest }: z.infer<typeof event>) => ({
  ...rest,
  eventId: id,
  eventType: type
});

export const activityLog = triggerGroup(spec, {
  key: 'activity_log',
  name: 'Activity Log',
  description: 'Watch new entries in the ChatBotKit account event log.',
  eventSchema: event
})
  .routingMatchers(async ctx => [{ source: sourceId(ctx.auth.token, ctx.config.runAsUserId) }])
  .polling({
    intervalSeconds,
    pollEvents: async ctx => {
      const source = sourceId(ctx.auth.token, ctx.config.runAsUserId);
      const client = new Client({
        token: ctx.auth.token,
        runAsUserId: ctx.config.runAsUserId
      });
      const now = Date.now();
      const saved =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              state,
              ctx.input.state,
              'Invalid ChatBotKit event checkpoint.'
            );
      if (!saved || saved.source !== source) {
        parseWithServiceError(
          page,
          await client.listEventLogs({ order: 'desc', take: 1 }),
          'ChatBotKit returned an invalid event log page.'
        );
        return {
          events: [],
          updatedState: { source, startedAt: now, through: now, seen: [] }
        };
      }

      const { pending } = saved;
      const until = pending?.until ?? now - visibilityDelay;
      if (until <= saved.through) return { events: [] };
      const from = Math.max(saved.startedAt, saved.through - overlap, saved.overlapFrom ?? 0);
      let overlapFrom = pending?.overlapFrom ?? Math.max(saved.startedAt, until - overlap);
      const known = new Set([...saved.seen, ...(pending?.seen ?? [])].map(entry => entry.key));
      const recent = new Map(
        [...saved.seen, ...(pending?.seen ?? [])]
          .filter(entry => entry.at >= overlapFrom)
          .map(({ key, at }) => [key, at])
      );
      const events: { payload: z.infer<typeof event>; idempotencyKey: string }[] = [];
      const cursors = new Set(pending?.cursorHistory);
      let cursor: string | null | undefined = pending?.cursor;
      let lastAt = pending?.lastAt ?? null;
      const boundaryIds = new Set(pending?.boundaryIds);
      let complete = false;
      for (let index = 0; index < maxPages; index++) {
        let response: unknown;
        try {
          response = await client.listEventLogs({
            cursor: cursor ?? undefined,
            order: 'desc',
            take: pageSize
          });
        } catch (error) {
          const status = getUpstreamErrorStatus(error);
          if (
            index !== 0 ||
            !pending ||
            (status !== 400 && status !== 410 && status !== 422)
          ) {
            throw error;
          }
          // Reissue the same read without the saved cursor. The next request
          // must succeed before recording any progress in this fixed window.
          cursor = undefined;
          lastAt = null;
          cursors.clear();
          boundaryIds.clear();
          ctx.warn('chatbotkit_event_log_cursor_restart');
          continue;
        }
        const result: z.infer<typeof page> = parseWithServiceError(
          page,
          response,
          'ChatBotKit returned an invalid event log page.'
        );
        for (const row of result.items) {
          if (lastAt !== null && row.createdAt > lastAt) {
            throw createApiServiceError('ChatBotKit returned the event log out of order.');
          }
          if (row.createdAt !== lastAt) {
            boundaryIds.clear();
            lastAt = row.createdAt;
          }
          if (row.createdAt < from) {
            complete = true;
            continue;
          }
          if (row.createdAt <= saved.startedAt || row.createdAt > until) continue;
          const key = seenEntryKey(row.id);
          if (row.createdAt >= overlapFrom) recent.set(key, row.createdAt);
          const alreadySeen = known.has(key) || boundaryIds.has(key);
          boundaryIds.add(key);
          if (alreadySeen) continue;
          known.add(key);
          events.push({ payload: row, idempotencyKey: row.id });
        }
        cursor = result.cursor;
        if (complete || !cursor) {
          complete = true;
          break;
        }
        assertNewPageToken(cursors, seenEntryKey(cursor), () =>
          createApiServiceError('ChatBotKit repeated an event log cursor.')
        );
      }
      if (recent.size > maxSeen) {
        const byTime = [...recent.values()].sort((a, b) => b - a);
        const firstDropped = byTime[maxSeen];
        if (firstDropped !== undefined) overlapFrom = firstDropped + 1;
        ctx.warn('chatbotkit_event_log_overlap_limit');
      }
      const seen = [...recent]
        .filter(([, at]) => at >= overlapFrom)
        .map(([key, at]) => ({ key, at }));
      return {
        events: events.reverse(),
        updatedState:
          !complete && cursor
            ? {
                ...saved,
                pending: {
                  until,
                  cursor,
                  cursorHistory: [...cursors].slice(-maxCursorHistory),
                  lastAt,
                  boundaryIds: [...boundaryIds].slice(-maxSeen),
                  overlapFrom,
                  seen
                }
              }
            : { source, startedAt: saved.startedAt, through: until, overlapFrom, seen }
      };
    }
  })
  .build();

export const eventLogged = SlateTrigger.create(spec, {
  key: 'event_logged',
  name: 'Event Logged'
})
  .triggerGroup(activityLog)
  .input(event)
  .output(output)
  .eventAttributes(['eventType', 'conversationId', 'botId', 'contactId', 'taskId'])
  .matches(payload => event.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: 'platform.event_logged',
    id: input.id,
    output: asOutput(input)
  }))
  .build();

const created = event.extend({
  type: z.literal('conversation.create'),
  conversationId: id
});
const createdOutput = output.extend({ conversationId: id });
export const conversationCreated = SlateTrigger.create(spec, {
  key: 'conversation_created',
  name: 'Conversation Created'
})
  .triggerGroup(activityLog)
  .input(created)
  .output(createdOutput)
  .eventAttributes(['conversationId', 'botId', 'contactId'])
  .matches(payload => created.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: 'conversation.created',
    id: input.id,
    output: { ...asOutput(input), conversationId: input.conversationId }
  }))
  .build();
