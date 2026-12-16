import { z } from 'zod';
import type { SlackClient } from './client';
import { isSlackApiErrorCode, slackServiceError } from './errors';
import type {
  SlackConversation,
  SlackLegacySearchPage,
  SlackSearchChannelType,
  SlackUser
} from './types';

const DAY_SECONDS = 86_400;
// Slack date modifiers use the searcher's time zone, so widen them and filter exactly afterwards.
const DATE_MODIFIER_MARGIN_DAYS = 2;
const MAX_EMPTY_SEARCH_PAGES = 5;
const MAX_LIST_SCAN_PAGES = 5;
const LIST_SCAN_PAGE_SIZE = 200;

export const ALL_CHANNEL_TYPES: SlackSearchChannelType[] = [
  'public_channel',
  'private_channel',
  'im',
  'mpim'
];

let scanCursorSchema = z
  .object({
    cursor: z.string().min(1).optional(),
    offset: z.number().int().nonnegative()
  })
  .strict();

let legacySearchCursorSchema = z
  .object({
    page: z.number().int().min(1).optional(),
    channels: scanCursorSchema.optional(),
    users: scanCursorSchema.optional()
  })
  .strict();

export type ListScanCursor = z.infer<typeof scanCursorSchema>;
export type LegacySearchCursor = z.infer<typeof legacySearchCursorSchema>;

export let encodeLegacySearchCursor = (cursor: LegacySearchCursor) => {
  let parsed = legacySearchCursorSchema.parse(cursor);
  if (Object.keys(parsed).length === 0) return undefined;
  return Buffer.from(JSON.stringify(parsed)).toString('base64url');
};

export let decodeLegacySearchCursor = (value?: string): LegacySearchCursor | undefined => {
  if (!value) return undefined;

  try {
    return legacySearchCursorSchema.parse(
      JSON.parse(Buffer.from(value, 'base64url').toString('utf8'))
    );
  } catch {
    throw slackServiceError(
      'Invalid search cursor. Pass the nextCursor value returned by the previous search.'
    );
  }
};

let toSlackDate = (seconds: number) =>
  new Date(Math.max(0, seconds) * 1000).toISOString().slice(0, 10);

export let buildLegacySearchQuery = (
  query: string,
  options: { before?: number; after?: number; channelId?: string } = {}
) => {
  let parts = [query.trim()];
  if (options.channelId) parts.push(`in:<#${options.channelId}>`);
  if (options.after !== undefined) {
    parts.push(
      `after:${toSlackDate(options.after - DATE_MODIFIER_MARGIN_DAYS * DAY_SECONDS)}`
    );
  }
  if (options.before !== undefined) {
    parts.push(
      `before:${toSlackDate(options.before + DATE_MODIFIER_MARGIN_DAYS * DAY_SECONDS)}`
    );
  }
  return parts.join(' ');
};

let getMessageChannelType = (
  match: Record<string, any>
): SlackSearchChannelType | undefined => {
  let channel = match.channel;
  if (!channel || typeof channel !== 'object') return undefined;

  if (channel.is_im || (typeof channel.id === 'string' && channel.id.startsWith('D'))) {
    return 'im';
  }
  if (channel.is_mpim) return 'mpim';
  if (channel.is_private === true || channel.is_group === true) return 'private_channel';
  if (channel.is_private === false || channel.is_channel === true) return 'public_channel';
  return undefined;
};

let hasEntries = (value: unknown) => Array.isArray(value) && value.length > 0;

let shareIds = (shares: unknown) =>
  shares && typeof shares === 'object' ? Object.keys(shares) : [];

let isFileInRequestedConversation = (
  file: Record<string, any>,
  channelTypes: SlackSearchChannelType[]
) => {
  let privateShareIds = shareIds(file.shares?.private);
  let sharedPublicly =
    file.is_public === true ||
    hasEntries(file.channels) ||
    shareIds(file.shares?.public).length > 0;
  let sharedInDm = hasEntries(file.ims) || privateShareIds.some(id => id.startsWith('D'));
  let sharedInGroup =
    hasEntries(file.groups) || privateShareIds.some(id => !id.startsWith('D'));

  if (channelTypes.includes('public_channel') && sharedPublicly) return true;
  if (channelTypes.includes('im') && sharedInDm) return true;
  // Slack does not tell private channels and group DMs apart for files,
  // so only return those files when both conversation types were requested.
  return (
    channelTypes.includes('private_channel') && channelTypes.includes('mpim') && sharedInGroup
  );
};

let isWithinRange = (seconds: number, range: { before?: number; after?: number }) => {
  if (!Number.isFinite(seconds))
    return range.before === undefined && range.after === undefined;
  if (range.after !== undefined && seconds < range.after) return false;
  if (range.before !== undefined && seconds > range.before) return false;
  return true;
};

export type LegacyMatchFilter = {
  channelTypes: SlackSearchChannelType[];
  includeBots?: boolean;
  before?: number;
  after?: number;
};

export let keepMessageMatch =
  (filter: LegacyMatchFilter) =>
  (match: Record<string, any>): boolean => {
    let type = getMessageChannelType(match);
    if (!type || !filter.channelTypes.includes(type)) return false;
    if (!filter.includeBots && (match.bot_id || match.subtype === 'bot_message')) return false;
    return isWithinRange(Number(match.ts), filter);
  };

export let keepFileMatch =
  (filter: LegacyMatchFilter) =>
  (file: Record<string, any>): boolean => {
    if (!isFileInRequestedConversation(file, filter.channelTypes)) return false;
    if (!filter.includeBots && file.bot_id) return false;
    return isWithinRange(Number(file.timestamp ?? file.created), filter);
  };

export let collectLegacySearchPage = async (options: {
  startPage: number;
  limit: number;
  fetchPage: (page: number) => Promise<SlackLegacySearchPage>;
  keep: (match: Record<string, any>) => boolean;
}) => {
  let page = options.startPage;

  for (let fetched = 1; ; fetched++) {
    let result = await options.fetchPage(page);
    let matches = result.matches.filter(options.keep).slice(0, options.limit);

    if (matches.length > 0 || !result.hasMore || fetched >= MAX_EMPTY_SEARCH_PAGES) {
      return { matches, nextPage: result.hasMore ? page + 1 : undefined };
    }

    page++;
  }
};

export let matchesQueryTerms = (query: string, fields: unknown[]) => {
  let terms = query
    .toLowerCase()
    .split(/\s+/)
    .map(term => term.replace(/^[#@]/, ''))
    .filter(Boolean);
  let haystack = fields
    .filter((field): field is string => typeof field === 'string')
    .join(' ')
    .toLowerCase();

  return terms.every(term => haystack.includes(term));
};

export let scanListForMatches = async <T>(options: {
  start?: ListScanCursor;
  limit: number;
  fetchPage: (cursor?: string) => Promise<{ items: T[]; nextCursor?: string }>;
  keep: (item: T) => boolean;
}): Promise<{ items: T[]; next?: ListScanCursor }> => {
  let cursor = options.start?.cursor;
  let offset = options.start?.offset ?? 0;
  let items: T[] = [];

  for (let scanned = 0; scanned < MAX_LIST_SCAN_PAGES; scanned++) {
    let page = await options.fetchPage(cursor);

    for (let index = offset; index < page.items.length; index++) {
      let item = page.items[index]!;
      if (!options.keep(item)) continue;

      items.push(item);
      if (items.length < options.limit) continue;

      if (index + 1 < page.items.length) return { items, next: { cursor, offset: index + 1 } };
      return {
        items,
        next: page.nextCursor ? { cursor: page.nextCursor, offset: 0 } : undefined
      };
    }

    if (!page.nextCursor) return { items };
    cursor = page.nextCursor;
    offset = 0;
  }

  return { items, next: cursor ? { cursor, offset: 0 } : undefined };
};

export let legacySearchError = (error: unknown) => {
  if (isSlackApiErrorCode(error, 'missing_scope')) {
    return slackServiceError(
      'Slack search requires the search:read user scope. Reconnect Slack to grant it.'
    );
  }
  return error;
};

export let searchChannelDirectory = async (
  client: SlackClient,
  options: {
    query: string;
    channelTypes: SlackSearchChannelType[];
    includeArchived?: boolean;
    limit: number;
    start?: ListScanCursor;
  }
) => {
  let types = options.channelTypes.filter(
    type => type === 'public_channel' || type === 'private_channel'
  );
  if (types.length === 0) return { items: [] as SlackConversation[] };

  try {
    return await scanListForMatches<SlackConversation>({
      start: options.start,
      limit: options.limit,
      fetchPage: async cursor => {
        let page = await client.listConversations({
          types: types.join(','),
          excludeArchived: !options.includeArchived,
          limit: LIST_SCAN_PAGE_SIZE,
          cursor
        });
        return { items: page.channels ?? [], nextCursor: page.nextCursor };
      },
      keep: channel =>
        (options.includeArchived || !channel.is_archived) &&
        matchesQueryTerms(options.query, [
          channel.name,
          channel.name_normalized,
          channel.topic?.value,
          channel.purpose?.value
        ])
    });
  } catch (error) {
    if (isSlackApiErrorCode(error, 'missing_scope')) {
      throw slackServiceError(
        types.includes('private_channel')
          ? 'Channel search requires channels:read, plus groups:read for private channels. Reconnect Slack to grant them.'
          : 'Channel search requires channels:read. Reconnect Slack to grant it.'
      );
    }
    throw error;
  }
};

export let searchUserDirectory = async (
  client: SlackClient,
  options: {
    query: string;
    includeBots?: boolean;
    includeDeleted?: boolean;
    limit: number;
    start?: ListScanCursor;
  }
) => {
  try {
    return await scanListForMatches<SlackUser>({
      start: options.start,
      limit: options.limit,
      fetchPage: async cursor => {
        let page = await client.listUsers({ limit: LIST_SCAN_PAGE_SIZE, cursor });
        return { items: page.members ?? [], nextCursor: page.nextCursor };
      },
      keep: user => {
        if (!options.includeBots && (user.is_bot || user.id === 'USLACKBOT')) return false;
        if (!options.includeDeleted && user.deleted) return false;
        let profile = (user.profile ?? {}) as Record<string, unknown>;
        return matchesQueryTerms(options.query, [
          user.name,
          user.real_name,
          profile.real_name,
          profile.display_name,
          profile.email,
          profile.title
        ]);
      }
    });
  } catch (error) {
    if (isSlackApiErrorCode(error, 'missing_scope')) {
      throw slackServiceError('User search requires users:read. Reconnect Slack to grant it.');
    }
    throw error;
  }
};

export type SlackSearchContentType = 'messages' | 'files' | 'channels' | 'users';

export let searchWorkspaceContent = async (
  client: SlackClient,
  options: {
    query: string;
    contentTypes: SlackSearchContentType[];
    channelTypes: SlackSearchChannelType[];
    before?: number;
    after?: number;
    includeBots?: boolean;
    limit: number;
    sort: 'score' | 'timestamp';
    sortDir: 'asc' | 'desc';
    cursor?: string;
  }
) => {
  let cursor = decodeLegacySearchCursor(options.cursor);
  let wants = (type: SlackSearchContentType) =>
    options.contentTypes.includes(type) &&
    (!cursor || (type === 'messages' || type === 'files' ? !!cursor.page : !!cursor[type]));
  let next: LegacySearchCursor = {};
  let messages: Record<string, any>[] = [];
  let files: Record<string, any>[] = [];

  if (wants('messages') || wants('files')) {
    let filter: LegacyMatchFilter = {
      channelTypes: options.channelTypes,
      includeBots: options.includeBots,
      before: options.before,
      after: options.after
    };
    let query = buildLegacySearchQuery(options.query, filter);
    let page = cursor?.page ?? 1;

    try {
      for (let fetched = 1; ; fetched++, page++) {
        let result = await client.searchAll({
          query,
          count: options.limit,
          page,
          sort: options.sort,
          sortDir: options.sortDir
        });
        messages = wants('messages')
          ? result.messages.matches.filter(keepMessageMatch(filter)).slice(0, options.limit)
          : [];
        files = wants('files')
          ? result.files.matches.filter(keepFileMatch(filter)).slice(0, options.limit)
          : [];
        let hasMore =
          (wants('messages') && result.messages.hasMore) ||
          (wants('files') && result.files.hasMore);

        if (
          messages.length > 0 ||
          files.length > 0 ||
          !hasMore ||
          fetched >= MAX_EMPTY_SEARCH_PAGES
        ) {
          if (hasMore) next.page = page + 1;
          break;
        }
      }
    } catch (error) {
      throw legacySearchError(error);
    }
  }

  let channels: SlackConversation[] = [];
  if (wants('channels')) {
    let result = await searchChannelDirectory(client, {
      query: options.query,
      channelTypes: options.channelTypes,
      limit: options.limit,
      start: cursor?.channels
    });
    channels = result.items;
    if (result.next) next.channels = result.next;
  }

  let users: SlackUser[] = [];
  if (wants('users')) {
    let result = await searchUserDirectory(client, {
      query: options.query,
      includeBots: options.includeBots,
      limit: options.limit,
      start: cursor?.users
    });
    users = result.items;
    if (result.next) next.users = result.next;
  }

  return {
    messages,
    files,
    channels: channels as unknown as Record<string, unknown>[],
    users: users as unknown as Record<string, unknown>[],
    nextCursor: encodeLegacySearchCursor(next)
  };
};
