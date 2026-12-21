import { frontServiceError } from './errors';

let invalidPageToken = (message: string) => {
  let error = frontServiceError(message);
  error.data.reason = 'front_invalid_page_token';
  return error;
};

let isFrontApiHost = (hostname: string) =>
  hostname === 'frontapp.com' || hostname.endsWith('.frontapp.com');

export let normalizeFrontPageToken = (value: string | null | undefined) => {
  let trimmed = value?.trim();
  if (!trimmed) return undefined;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) return trimmed;

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw invalidPageToken('Invalid page token: the next-page URL could not be parsed.');
  }

  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.port ||
    !isFrontApiHost(url.hostname.toLowerCase())
  ) {
    throw invalidPageToken('Invalid page token: the next-page URL is not a Front API URL.');
  }

  let pageToken = url.searchParams.get('page_token')?.trim();
  if (!pageToken) {
    throw invalidPageToken('Invalid page token: the next-page URL has no page_token.');
  }

  return pageToken;
};

export let getFrontNextPageToken = (pagination: { next?: string | null } | undefined) => {
  try {
    return normalizeFrontPageToken(pagination?.next);
  } catch {
    return undefined;
  }
};
