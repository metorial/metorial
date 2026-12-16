import { SlateTool } from 'slates';
import { z } from 'zod';
import { slackUserAuthMethods } from '../lib/auth-methods';
import { SlackClient } from '../lib/client';
import { searchWorkspaceContent } from '../lib/legacy-search';
import { slackActionScopes } from '../lib/scopes';
import { spec } from '../spec';

const CHANNEL_TYPES: ['public_channel'] = ['public_channel'];

let searchResultSchema = z.record(z.string(), z.unknown());

export let searchPublic = SlateTool.create(spec, {
  name: 'Search Public Content',
  key: 'search_public',
  description:
    'Search messages and other discoverable content in public Slack channels by keyword. This tool never returns private-channel, DM, or group-DM content; use search_public_and_private only after the user has consented to that broader search. Results default to messages; files, channels, and users can be added with contentTypes.',
  instructions: [
    'Use several focused queries and follow important message results with read_thread or conversation reads.',
    'Use search_channels to resolve channel names and search_users to resolve people before composing channel- or person-scoped queries.',
    'Use search_messages or search_files when only message results or only file results are needed.'
  ],
  constraints: [
    'Requires a user token with search:read.',
    'Channel results require channels:read, and user results require users:read.'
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
          'Keywords to search for. Prefer the structured before and after parameters over date modifiers in the query.'
        ),
      contentTypes: z
        .array(z.enum(['messages', 'files', 'channels', 'users']))
        .min(1)
        .optional()
        .describe('Result types to include (default: messages).'),
      before: z
        .number()
        .int()
        .nonnegative()
        .optional()
        .describe('Only return content at or before this Unix timestamp.'),
      after: z
        .number()
        .int()
        .nonnegative()
        .optional()
        .describe('Only return content at or after this Unix timestamp.'),
      includeBots: z
        .boolean()
        .optional()
        .describe('Include content authored by bots (default: false).'),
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
      messages: z.array(searchResultSchema).describe('Matching public messages.'),
      files: z.array(searchResultSchema).describe('Matching public files.'),
      channels: z.array(searchResultSchema).describe('Matching public channels.'),
      users: z.array(searchResultSchema).describe('Matching users.'),
      nextCursor: z.string().optional().describe('Cursor for the next page of results.')
    })
  )
  .handleInvocation(async ctx => {
    let client = new SlackClient(ctx.auth.token);
    let result = await searchWorkspaceContent(client, {
      query: ctx.input.query,
      contentTypes: ctx.input.contentTypes ?? ['messages'],
      channelTypes: CHANNEL_TYPES,
      before: ctx.input.before,
      after: ctx.input.after,
      includeBots: ctx.input.includeBots,
      limit: ctx.input.limit ?? 20,
      sort: ctx.input.sort ?? 'score',
      sortDir: ctx.input.sortDir ?? 'desc',
      cursor: ctx.input.cursor
    });
    let count =
      result.messages.length +
      result.files.length +
      result.channels.length +
      result.users.length;

    return {
      output: result,
      message: `Found ${count} public Slack search result(s) for "${ctx.input.query}".`
    };
  })
  .build();
