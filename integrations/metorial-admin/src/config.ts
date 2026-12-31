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

// There is no default API URL: guessing one would send credentials to the wrong installation.
export let getMetorialApiUrl = (auth?: { customApiUrl?: string }) => {
  let apiUrl = auth?.customApiUrl ?? getRuntimeInfo()?.metorial?.apiUrl;
  if (!apiUrl) {
    throw metorialValidationError(
      'Metorial Admin does not know the API URL of the Metorial installation running it. Update the installation, or connect with an API key and set the API URL.'
    );
  }

  return normalizeApiUrl(apiUrl);
};

export let config = SlateConfig.create(z.object({}));
