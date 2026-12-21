import { createApiServiceError } from 'slates';

let invalidSite = () =>
  createApiServiceError('Invalid Microsoft Graph site address.', {
    reason: 'microsoft_graph_invalid_site_address'
  });

// Site addresses can come from a copied URL or from a human-readable path.
// File names, by contrast, are always literal and use their own encoders.
export let encodeMicrosoftGraphSitePath = (path: string) => {
  if (typeof path !== 'string') throw invalidSite();
  let trimmed = path.replace(/^\/+|\/+$/g, '');
  if (!trimmed) return '';

  return trimmed
    .split('/')
    .map(segment => {
      let decoded: string;
      try {
        decoded = decodeURIComponent(segment.replace(/%(?![\da-f]{2})/gi, '%25'));
      } catch {
        throw invalidSite();
      }
      if (
        !decoded ||
        decoded === '.' ||
        decoded === '..' ||
        /[/\\:\p{Cc}\p{Cs}]/u.test(decoded)
      ) {
        throw invalidSite();
      }
      return encodeURIComponent(decoded);
    })
    .join('/');
};

export let encodeMicrosoftGraphSiteId = (value: string) => {
  if (typeof value !== 'string' || value === '.' || value === '..') throw invalidSite();
  if (/^[A-Za-z0-9._!,-]+$/.test(value)) return value;

  // Graph also accepts host:/sites/name: with optional trailing colon or slash.
  let match = /^([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*):\/(?!\/)([^:]+?)(?::\/?)?$/.exec(value);
  if (!match) throw invalidSite();
  let path = encodeMicrosoftGraphSitePath(match[2]!);
  if (!path) throw invalidSite();
  return `${match[1]}:/${path}:`;
};
