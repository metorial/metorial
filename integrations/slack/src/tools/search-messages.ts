import { SlateTool } from 'slates';
import { z } from 'zod';
import { slackUserAuthMethods } from '../lib/auth-methods';
import { SlackClient } from '../lib/client';
import {
  buildLegacySearchQuery,
  collectLegacySearchPage,
  decodeLegacySearchCursor,
  encodeLegacySearchCursor,
  keepMessageMatch,
  legacySearchError
} from '../lib/legacy-search';
import { slackActionScopes } from '../lib/scopes';
import { spec } from '../spec';

let messageResultSchema = z.record(z.string(), z.unknown());

export let searchMessages = SlateTool.create(spec, {
  name: 'Search Messages',
  key: 'search_messages',
  description:
    'Search messages across a Slack workspace by keyword. Public-channel results are the default. Widening channelTypes to private channels, DMs, or group DMs requires explicit user consent, and results never go beyond conversations the connected user can already read. Use search_public_and_private when message results should be combined with file, channel, or user results.',
  instructions: [
    'Obtain explicit user consent before widening channelTypes beyond public_channel because results may contain private-channel or direct-message content.',
    'Use keywords rather than a full question. Slack modifiers such as from:@name, in:#channel, or has:link narrow results; prefer the structured channelTypes, before, and after parameters for conversation type and time range.',
    'Follow important message results with read_thread or get_message for full context.'
  ],
  constraints: [
    'Requires a user token with search:read.',
    'Returns only content accessible to the connected user. Pages can hold fewer than limit results after channel-type filtering; continue with nextCursor.'
  ],
  tags: {
    destructive: false,
    readOnly: true
  }
})
  .scopes(slackActionScopes.search)
  .authMethods(slackUserAuthMethods)
  .input(
    z.object({
      query: z
        .string()
        .min(1)
        .describe(
          'Keywords to search for. Slack search modifiers such as from:@name or has:link are supported.'
        ),
      channelTypes: z
        .array(z.enum(['public_channel', 'private_channel', 'im', 'mpim']))
        .min(1)
        .optional()
        .describe(
          'Conversation types to include (default: public_channel). Private types require explicit user consent.'
        ),
      before: z
        .number()
        .int()
        .nonnegative()
        .optional()
        .describe('Only return messages at or before this Unix timestamp.'),
      after: z
        .number()
        .int()
        .nonnegative()
        .optional()
        .describe('Only return messages at or after this Unix timestamp.'),
      includeBots: z
        .boolean()
        .optional()
        .describe('Include messages authored by bots (default: false).'),
      cursor: z.string().optional().describe('Pagination cursor from a previous search.'),
      limit: z
        .number()
        .int()
        .min(1)
        .max(20)
        .optional()
        .describe('Maximum results to return (default: 20, max: 20).'),
      sort: z
        .enum(['score', 'timestamp'])
        .optional()
        .describe('Sort by relevance or timestamp (default: score).'),
      sortDir: z.enum(['asc', 'desc']).optional().describe('Sort direction (default: desc).')
    })
  )
  .output(
    z.object({
      messages: z.array(messageResultSchema).describe('Matching messages.'),
      nextCursor: z.string().optional().describe('Cursor for the next page of results.')
    })
  )
  .handleInvocation(async ctx => {
    let client = new SlackClient(ctx.auth.token);
    let channelTypes = ctx.input.channelTypes ?? ['public_channel'];
    let limit = ctx.input.limit ?? 20;
    let query = buildLegacySearchQuery(ctx.input.query, {
      before: ctx.input.before,
      after: ctx.input.after
    });

    try {
      let result = await collectLegacySearchPage({
        startPage: decodeLegacySearchCursor(ctx.input.cursor)?.page ?? 1,
        limit,
        fetchPage: page =>
          client.searchMessages({
            query,
            count: limit,
            page,
            sort: ctx.input.sort ?? 'score',
            sortDir: ctx.input.sortDir ?? 'desc'
          }),
        keep: keepMessageMatch({
          channelTypes,
          includeBots: ctx.input.includeBots,
          before: ctx.input.before,
          after: ctx.input.after
        })
      });

      return {
        output: {
          messages: result.matches,
          nextCursor: result.nextPage
            ? encodeLegacySearchCursor({ page: result.nextPage })
            : undefined
        },
        message: `Found ${result.matches.length} Slack message(s) matching "${ctx.input.query}".`
      };
    } catch (error) {
      throw legacySearchError(error);
    }
  })
  .build();
