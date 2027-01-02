import type {
  AxiosInstance,
  AxiosResponse,
  CreateAxiosDefaults,
  InternalAxiosRequestConfig
} from 'axios';
import baseAxios, { getAdapter, isAxiosError } from 'axios';
import { getCurrentContext } from '../context/hook';
import type { SlateAxiosErrorOptions } from '../error';
import { SlateError } from '../error';
import { createApiServiceError } from '../error/api';
import { guardAdapter, isAddressGuardEnabled } from './addressGuard';
import {
  attachHttpTraceDraft,
  recordHttpTraceFromError,
  recordHttpTraceFromResponse
} from './trace';
import { type AxiosUrlConfig, isAbsoluteRequestUrl } from './url';

export { buildAxiosRequestUrl, isAbsoluteRequestUrl } from './url';

export interface SlateAxiosDefaults extends CreateAxiosDefaults {
  errorMapping?: SlateAxiosErrorOptions;
}

export type SlateAxiosErrorAdapter = (error: unknown, operation: string) => unknown;

export interface SlateAuthenticatedAxiosDefaults extends SlateAxiosDefaults {
  authHeader?: {
    name?: string;
    value: string;
  };
  contentType?: string | false;
  errorAdapter?: (error: unknown) => unknown;
}

let applySlateInterceptors = (
  instance: AxiosInstance,
  errorMapping?: SlateAxiosErrorOptions
) => {
  instance.interceptors.request.use(
    request => {
      // Has to be called in the context of an action execution
      let ctx = getCurrentContext();
      let spec = ctx.specification;
      let providerToken = spec.key.replace(/[^A-Za-z0-9!#$%&'*+\-.^_`|~]/g, '-');

      request.headers.set('User-Agent', `slates.dev/1.0.0 ${providerToken || 'unknown'}`);
      request.headers.set('X-Slates-Provider', spec.key);

      let tracedRequest = attachHttpTraceDraft(request, ctx) as InternalAxiosRequestConfig & {
        __slatesTraceAdapterWrapped?: boolean;
      };

      if (!tracedRequest.__slatesTraceAdapterWrapped) {
        let adapter = guardAdapter(
          getAdapter(tracedRequest.adapter ?? baseAxios.defaults.adapter)
        );
        tracedRequest.adapter = async config => {
          try {
            let response = await adapter(config);
            return recordHttpTraceFromResponse(response);
          } catch (error) {
            if (isAxiosError(error)) {
              recordHttpTraceFromError(error);
            }
            throw error;
          }
        };
        tracedRequest.__slatesTraceAdapterWrapped = true;
      }

      return tracedRequest;
    },
    error => Promise.reject(error)
  );

  instance.interceptors.response.use(
    response => response,
    error => Promise.reject(SlateError.fromAxios(error, errorMapping))
  );
};

applySlateInterceptors(baseAxios);

// Instances from axios.create() don't have our interceptors, but they copy the default adapter.
if (isAddressGuardEnabled()) {
  baseAxios.defaults.adapter = guardAdapter(getAdapter(baseAxios.defaults.adapter));
}

export let pinAbsoluteUrlToBaseOrigin = <T extends AxiosUrlConfig>(config: T): T => {
  let { baseURL, url } = config;
  if (config.allowAbsoluteUrls !== false || !baseURL || !url || !isAbsoluteRequestUrl(url)) {
    return config;
  }

  let base: URL;
  let target: URL;
  try {
    base = new URL(baseURL);
    target = new URL(url, base);
  } catch (error) {
    throw createApiServiceError('The request URL is invalid.', {
      reason: 'request_url_invalid',
      parent: error
    });
  }

  if (target.origin !== base.origin || target.username || target.password) {
    throw createApiServiceError(
      `Refusing to send a request to ${target.origin}; only same-origin requests to ${base.origin} are allowed.`,
      { reason: 'request_url_origin_mismatch' }
    );
  }

  config.url = target.toString();
  config.allowAbsoluteUrls = true;
  return config;
};

export let createAxios = (config?: SlateAxiosDefaults) => {
  let { errorMapping, ...axiosConfig } = config ?? {};
  let instance = baseAxios.create({
    ...axiosConfig,
    ...(axiosConfig.baseURL !== undefined && axiosConfig.allowAbsoluteUrls === undefined
      ? { allowAbsoluteUrls: false }
      : {}),
    headers: {
      ...axiosConfig.headers
    }
  });

  applySlateInterceptors(instance, errorMapping);
  instance.interceptors.request.use(request => pinAbsoluteUrlToBaseOrigin(request));
  return instance;
};

export let createAuthenticatedAxios = (config: SlateAuthenticatedAxiosDefaults) => {
  let { authHeader, contentType = 'application/json', errorAdapter, ...axiosConfig } = config;
  let instance = createAxios({
    ...axiosConfig,
    headers: {
      ...(contentType === false ? {} : { 'Content-Type': contentType }),
      ...(authHeader ? { [authHeader.name ?? 'Authorization']: authHeader.value } : {}),
      ...axiosConfig.headers
    }
  });

  if (errorAdapter) {
    instance.interceptors.response.use(
      response => response,
      error => Promise.reject(errorAdapter(error))
    );
  }

  return instance;
};

export let requestAxios = async <T = unknown>(
  operation: string,
  request: () => Promise<AxiosResponse<T>>,
  errorAdapter: SlateAxiosErrorAdapter
) => {
  try {
    return await request();
  } catch (error) {
    throw errorAdapter(error, operation);
  }
};

export let requestAxiosData = async <T = unknown>(
  operation: string,
  request: () => Promise<AxiosResponse<T>>,
  errorAdapter: SlateAxiosErrorAdapter
) => {
  let response = await requestAxios(operation, request, errorAdapter);
  return response.data as T;
};

export let axios = createAxios();
