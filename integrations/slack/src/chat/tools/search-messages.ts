import { searchMessages as contract } from '@slates/adapter-chat';
import { slackUserAuthMethods } from '../../lib/auth-methods';
import {
  buildLegacySearchQuery,
  collectLegacySearchPage,
  keepMessageMatch
} from '../../lib/legacy-search';
import { slackActionScopes } from '../../lib/scopes';
import type { SlackMessage } from '../../lib/types';
import { spec } from '../../spec';
import { createSlackChatClient } from '../lib/client';
import { decodeSlackCursor, encodeSlackCursor } from '../lib/cursors';
import { getSlackIdentity, mapSlackMessage } from '../lib/mappers';

export let chatSearchMessages = contract
  .implement(spec)
  .scopes(slackActionScopes.search)
  .authMethods(slackUserAuthMethods)
  .handleInvocation(async ctx => {
    let client = createSlackChatClient(ctx, { action: contract.key });
    let cursor = decodeSlackCursor(
      ctx.input.cursor,
      ctx.input.direction ?? 'backward',
      contract.key
    );

    let channelId = ctx.input.channelId;
    let limit = Math.min(ctx.input.limit ?? 100, 100);
    let query = buildLegacySearchQuery(ctx.input.query, { channelId });
    let keepPublic = keepMessageMatch({ channelTypes: ['public_channel'] });

    let result = await collectLegacySearchPage({
      startPage: cursor.data.page ?? 1,
      limit,
      fetchPage: page =>
        client.searchMessages({
          query,
          count: limit,
          page,
          sort: 'timestamp',
          sortDir: cursor.direction === 'forward' ? 'asc' : 'desc'
        }),
      keep: match =>
        channelId ? match.channel?.id === channelId && !match.bot_id : keepPublic(match)
    });

    let identity = await getSlackIdentity(client);
    let matches = result.matches;

    let messages = await Promise.all(
      matches.map(match =>
        mapSlackMessage(
          client,
          match.channel?.id ?? ctx.input.channelId ?? '',
          {
            ...(match as unknown as SlackMessage),
            ts: match.ts ?? '0',
            channel: match.channel?.id,
            user: typeof match.user === 'string' ? match.user : match.user?.id
          },
          { identity }
        )
      )
    );

    return {
      output: {
        messages,
        nextCursor: result.nextPage
          ? encodeSlackCursor(cursor.direction, { page: result.nextPage })
          : undefined,
        raw: result
      },
      message: `Found ${messages.length} Slack message(s).`
    };
  })
  .build();
