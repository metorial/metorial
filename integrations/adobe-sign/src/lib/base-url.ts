import { adobeSignServiceError } from './errors';

let ADOBE_SIGN_HOST_SUFFIXES = ['adobesign.com', 'echosign.com'];

let isAdobeSignHost = (hostname: string) =>
  ADOBE_SIGN_HOST_SUFFIXES.some(
    suffix => hostname === suffix || hostname.endsWith(`.${suffix}`)
  );

export let defaultAdobeSignApiBaseUrl = (shard = 'na1') =>
  `https://api.${shard}.adobesign.com`;

export let resolveAdobeSignApiBaseUrl = (apiBaseUrl: string | undefined, shard?: string) => {
  let value = apiBaseUrl?.trim() || defaultAdobeSignApiBaseUrl(shard);

  let url: URL | undefined;
  try {
    url = new URL(value);
  } catch {}

  if (
    !url ||
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.port ||
    !isAdobeSignHost(url.hostname.toLowerCase())
  ) {
    let error = adobeSignServiceError(
      'Adobe Acrobat Sign returned an API access point that is not an Adobe Acrobat Sign HTTPS host.'
    );
    error.data.reason = 'adobe_sign_invalid_api_access_point';
    throw error;
  }

  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
};
