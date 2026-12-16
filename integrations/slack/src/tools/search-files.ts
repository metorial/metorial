import { SlateTool } from 'slates';
import { z } from 'zod';
import { slackUserAuthMethods } from '../lib/auth-methods';
import { SlackClient } from '../lib/client';
import {
  buildLegacySearchQuery,
  collectLegacySearchPage,
  decodeLegacySearchCursor,
  encodeLegacySearchCursor,
  keepFileMatch,
  legacySearchError
} from '../lib/legacy-search';
import { slackActionScopes } from '../lib/scopes';
import { spec } from '../spec';

let fileResultSchema = z.record(z.string(), z.unknown());

export let searchFiles = SlateTool.create(spec, {
  name: 'Search Files',
  key: 'search_files',
  description:
    'Search files shared across a Slack workspace by keyword. Files shared in public channels are the default. Widening channelTypes to private channels, DMs, or group DMs requires explicit user consent, and results never go beyond conversations the connected user can already read. Follow file results with read_file to download content.',
  instructions: [
    'Obtain explicit user consent before widening channelTypes beyond public_channel because results may reference private-channel or direct-message files.',
    'Use keywords rather than a full question; prefer the structured channelTypes, before, and after parameters over search modifiers in the query.',
    'Use read_file with a resolved file ID when file content is needed.'
  ],
  constraints: [
    'Requires a user token with search:read.',
    'Returns only files accessible to the connected user. Pages can hold fewer than limit results after channel-type filtering; continue with nextCursor.',
    'Files shared only in private channels or group DMs are returned only when channelTypes includes both private_channel and mpim, because Slack does not distinguish the two for files.'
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
        .describe('Keywords to search for in file names, titles, and content.'),
      channelTypes: z
        .array(z.enum(['public_channel', 'private_channel', 'im', 'mpim']))
        .min(1)
        .optional()
        .describe(
          'Conversation types the file must be shared in (default: public_channel). Private types require explicit user consent.'
        ),
      before: z
        .number()
        .int()
        .nonnegative()
        .optional()
        .describe('Only return files shared at or before this Unix timestamp.'),
      after: z
        .number()
        .int()
        .nonnegative()
        .optional()
        .describe('Only return files shared at or after this Unix timestamp.'),
      includeBots: z
        .boolean()
        .optional()
        .describe('Include files uploaded by bots (default: false).'),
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
      files: z.array(fileResultSchema).describe('Matching files.'),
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
          client.searchFiles({
            query,
            count: limit,
            page,
            sort: ctx.input.sort ?? 'score',
            sortDir: ctx.input.sortDir ?? 'desc'
          }),
        keep: keepFileMatch({
          channelTypes,
          includeBots: ctx.input.includeBots,
          before: ctx.input.before,
          after: ctx.input.after
        })
      });

      return {
        output: {
          files: result.matches,
          nextCursor: result.nextPage
            ? encodeLegacySearchCursor({ page: result.nextPage })
            : undefined
        },
        message: `Found ${result.matches.length} Slack file(s) matching "${ctx.input.query}".`
      };
    } catch (error) {
      throw legacySearchError(error);
    }
  })
  .build();
