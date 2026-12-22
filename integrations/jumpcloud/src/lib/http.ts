import axios, {
  AxiosError,
  AxiosHeaders,
  type AxiosResponse,
  getAdapter,
  type InternalAxiosRequestConfig,
  isAxiosError
} from 'axios';
import {
  createApiServiceError,
  createAuthenticatedAxios,
  getResponseHeaderValue
} from 'slates';
import { matches, upstream } from './validation';

type Options = {
  baseURL?: string;
  token?: string;
  bearer?: boolean;
  orgId?: string;
  authorization?: string;
  secrets: readonly string[];
  omitHttpTrace?: boolean;
};
function screen(
  value: unknown,
  secrets: readonly string[],
  budget: { count: number },
  depth = 0
): { value: unknown; changed: boolean } {
  if (++budget.count > 100_000 || depth > 32)
    return { value: '[withheld: inspection bound]', changed: true };
  if (typeof value === 'string')
    return matches(value, secrets)
      ? { value: '[withheld: credential reflection]', changed: true }
      : { value, changed: false };
  if (!value || typeof value !== 'object') return { value, changed: false };
  let changed = false;
  if (Array.isArray(value)) {
    const values = value.map(v => {
      const result = screen(v, secrets, budget, depth + 1);
      changed ||= result.changed;
      return result.value;
    });
    return { value: values, changed };
  }
  const entries = Object.entries(value).map(([key, child]) => {
    const unsafe = matches(key, secrets);
    const result = screen(child, secrets, budget, depth + 1);
    changed ||= unsafe || result.changed;
    return [unsafe ? '[withheld: credential key]' : key, result.value];
  });
  return { value: Object.fromEntries(entries), changed };
}
function safeResponse(response: AxiosResponse, secrets: readonly string[]) {
  const raw = response.data;
  let parsed: unknown = raw,
    wasJson = false;
  if (
    typeof raw === 'string' &&
    getResponseHeaderValue(response.headers, 'content-type')?.includes('json')
  ) {
    try {
      parsed = JSON.parse(raw);
      wasJson = true;
    } catch {}
  }
  const body = screen(parsed, secrets, { count: 0 });
  const headers = screen(Object.fromEntries(Object.entries(response.headers)), secrets, {
    count: 0
  });
  const statusText = screen(response.statusText, secrets, { count: 0 });
  return {
    changed: body.changed || headers.changed || statusText.changed,
    response: {
      ...response,
      data: body.changed ? (wasJson ? JSON.stringify(body.value) : body.value) : raw,
      headers: AxiosHeaders.from(headers.value as Record<string, string>),
      statusText: String(statusText.value ?? '')
    }
  };
}
function safeFailure(
  error: unknown,
  config: InternalAxiosRequestConfig,
  secrets: readonly string[]
) {
  const response =
    isAxiosError(error) && error.response
      ? safeResponse(error.response, secrets).response
      : undefined;
  const code =
    isAxiosError(error) && typeof error.code === 'string' && !matches(error.code, secrets)
      ? error.code
      : undefined;
  return new AxiosError(
    'JumpCloud request failed; reconnect or check the requested operation.',
    code,
    config,
    undefined,
    response
  );
}
export function httpClient(options: Options) {
  const authHeader = options.authorization
    ? { name: 'Authorization', value: options.authorization }
    : options.token
      ? {
          name: options.bearer ? 'Authorization' : 'x-api-key',
          value: options.bearer ? `Bearer ${options.token}` : options.token
        }
      : undefined;
  const defaults = {
    baseURL: options.baseURL,
    headers: {
      Accept: 'application/json',
      ...(options.orgId ? { 'x-org-id': options.orgId } : {})
    },
    maxRedirects: 0,
    timeout: 30_000,
    maxContentLength: 4 * 1024 * 1024,
    maxBodyLength: 1024 * 1024
  };
  // Lifecycle rows are validated after the request. Avoid tracing an unvalidated audit
  // body, provider error detail, or opaque continuation cursor before that check.
  const client = options.omitHttpTrace
    ? axios.create({
        ...defaults,
        allowAbsoluteUrls: false,
        headers: {
          ...defaults.headers,
          'Content-Type': 'application/json',
          ...(authHeader ? { [authHeader.name]: authHeader.value } : {})
        }
      })
    : createAuthenticatedAxios({
        ...defaults,
        authHeader,
        errorAdapter: error => upstream(error)
      });
  const native = getAdapter(client.defaults.adapter);
  client.defaults.adapter = async config => {
    let response: AxiosResponse;
    try {
      response = await native(config);
    } catch (error) {
      if (options.omitHttpTrace) {
        const status = isAxiosError(error) ? error.response?.status : undefined;
        throw createApiServiceError('JumpCloud could not read user lifecycle events.', {
          reason: 'jumpcloud_lifecycle_read',
          upstreamStatus:
            typeof status === 'number' &&
            Number.isInteger(status) &&
            status >= 400 &&
            status <= 599
              ? status
              : undefined
        });
      }
      throw safeFailure(error, config, options.secrets);
    }
    const safe = safeResponse(response, options.secrets);
    if (safe.changed) {
      if (options.omitHttpTrace)
        throw createApiServiceError(
          'JumpCloud lifecycle content did not pass credential screening.'
        );
      throw new AxiosError(
        'JumpCloud reflected a connection credential; content was withheld.',
        'JUMPCLOUD_REFLECTION',
        config,
        undefined,
        safe.response
      );
    }
    return safe.response;
  };
  return client;
}
