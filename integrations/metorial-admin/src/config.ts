import { getRuntimeInfo, SlateConfig } from 'slates';
import { z } from 'zod';
import { metorialValidationError } from './lib/errors';

export let DEFAULT_API_VERSION = 'mt_2026_01_01_magnetar';

export let normalizeApiUrl = (apiUrl: string) => {
  let url: URL;
  try {
    url = new URL(apiUrl.trim());
  } catch {
    throw metorialValidationError(`Invalid Metorial API URL: ${apiUrl}`);
  }

  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw metorialValidationError('Metorial API URL must use http or https.');
  }

  return `${url.origin}${url.pathname}`.replace(/\/+$/, '');
};

let isMetorialCloud = (apiUrl: string) => new URL(apiUrl).hostname.endsWith('.metorial.com');

// There is no default API URL: credentials belong to one installation, so it has to be known.
export let getMetorialApiUrl = (auth?: { customApiUrl?: string }) => {
  let environmentApiUrl = getRuntimeInfo()?.metorial?.apiUrl;
  if (environmentApiUrl) {
    environmentApiUrl = normalizeApiUrl(environmentApiUrl);
    if (isMetorialCloud(environmentApiUrl)) return environmentApiUrl;
  }

  let apiUrl = auth?.customApiUrl ?? environmentApiUrl;
  if (!apiUrl) {
    throw metorialValidationError(
      'Metorial Admin does not know the API URL of the Metorial installation running it. Update the installation, or connect with an API key and set the API URL.'
    );
  }

  return normalizeApiUrl(apiUrl);
};

export let config = SlateConfig.create(z.object({}));
