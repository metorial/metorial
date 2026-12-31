import { getRuntimeInfo, SlateConfig } from 'slates';
import { z } from 'zod';
import { metorialValidationError } from './lib/errors';

export let DEFAULT_API_VERSION = 'mt_2026_01_01_magnetar';

// There is no default API URL: guessing one would send credentials to the wrong installation.
export let getMetorialApiUrl = () => {
  let apiUrl = getRuntimeInfo()?.metorial?.apiUrl;
  if (!apiUrl) {
    throw metorialValidationError(
      'Metorial Admin does not know the API URL of the Metorial installation running it. Update the installation to a version that provides it.'
    );
  }

  return apiUrl.replace(/\/+$/, '');
};

export let config = SlateConfig.create(z.object({}));
