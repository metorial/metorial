import { SlateTool } from 'slates';
import { z } from 'zod';
import { slackUserAuthMethods } from '../lib/auth-methods';
import { SlackClient } from '../lib/client';
import { ALL_CHANNEL_TYPES, searchWorkspaceContent } from '../lib/legacy-search';
import { slackActionScopes } from '../lib/scopes';
import { spec } from '../spec';

let searchResultSchema = z.record(z.string(), z.unknown());

export let searchPublicAndPrivate = SlateTool.create(spec, {
  name: 'Search Public and Private Content',
  key: 'search_public_and_private',
  description:
    'Consent-sensitive keyword search across public channels and the private channels, DMs, and group DMs accessible to the connected Slack user. Invoke this tool only after the user explicitly consents to searching private or direct-message content. It never expands access beyond conversations that connected user can already read. By default it searches messages across public channels, private channels, DMs, and group DMs.',
  instructions: [
    'Obtain explicit user consent before invoking this tool because results may contain private-channel or direct-message content.',
    'Use channelTypes to narrow the authorized search when the request names a specific conversation class.',
    'Use search_public when the request can be satisfied entirely from public channels.'
  ],
  constraints: [
    'Requires a user token with search:read.',
    'Channel results require channels:read (plus groups:read for private channels), and user results require users:read.',
    'Searches only content accessible to the connected Slack user.'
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
          'Keywords to search for. Prefer the structured channelTypes, before, and after parameters over modifiers in the query.'
        ),
      contentTypes: z
        .array(z.enum(['messages', 'files', 'channels', 'users']))
        .min(1)
        .optional()
        .describe('Result types to include (default: messages).'),
      channelTypes: z
        .array(z.enum(['public_channel', 'private_channel', 'im', 'mpim']))
        .min(1)
        .optional()
        .describe(
          'Conversation types to search (default: public_channel, private_channel, im, and mpim).'
        ),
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
      messages: z.array(searchResultSchema).describe('Matching messages.'),
      files: z.array(searchResultSchema).describe('Matching files.'),
      channels: z.array(searchResultSchema).describe('Matching channels.'),
      users: z.array(searchResultSchema).describe('Matching users.'),
      nextCursor: z.string().optional().describe('Cursor for the next page of results.')
    })
  )
  .handleInvocation(async ctx => {
    let client = new SlackClient(ctx.auth.token);
    let result = await searchWorkspaceContent(client, {
      query: ctx.input.query,
      contentTypes: ctx.input.contentTypes ?? ['messages'],
      channelTypes: ctx.input.channelTypes ?? ALL_CHANNEL_TYPES,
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
      message: `Found ${count} authorized public/private Slack search result(s) for "${ctx.input.query}".`
    };
  })
  .build();
