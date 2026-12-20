let ABSOLUTE_URL_PATTERN = /^([a-z][a-z\d+\-.]*:)?\/\//i;

export interface AxiosUrlConfig {
  baseURL?: string;
  url?: string;
  allowAbsoluteUrls?: boolean;
}

export let isAbsoluteRequestUrl = (url: string) => ABSOLUTE_URL_PATTERN.test(url);

let combineUrls = (baseURL: string, url: string) =>
  url ? `${baseURL.replace(/\/?\/$/, '')}/${url.replace(/^\/+/, '')}` : baseURL;

// Mirrors axios buildFullPath, including the baseURL join forced by allowAbsoluteUrls: false.
export let buildAxiosRequestUrl = ({
  baseURL,
  url = '',
  allowAbsoluteUrls
}: AxiosUrlConfig) => {
  let fullUrl =
    baseURL && (!isAbsoluteRequestUrl(url) || allowAbsoluteUrls === false)
      ? combineUrls(baseURL, url)
      : url;

  try {
    return new URL(fullUrl).toString();
  } catch {
    return fullUrl;
  }
};
