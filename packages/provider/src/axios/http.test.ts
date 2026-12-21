import baseAxios, {
  AxiosError,
  type AxiosResponse,
  type InternalAxiosRequestConfig
} from 'axios';
import { describe, expect, it } from 'vitest';
import { SlateContext } from '../context/context';
import { runWithContext } from '../context/hook';
import { SlateError } from '../error';
import {
  createAuthenticatedAxios,
  createAxios,
  requestAxios,
  requestAxiosData
} from './index';

let testLogger = { debug() {}, error() {}, info() {}, progress() {}, warn() {} } as any;

let createContext = () => new SlateContext({}, {}, {}, { key: 'example' } as any, testLogger);

let BASE = 'https://api.example.test/v1';

let createRecorder = (status = 200) => {
  let urls: string[] = [];
  let adapter = async (config: InternalAxiosRequestConfig): Promise<AxiosResponse> => {
    urls.push(
      baseAxios.getUri({
        baseURL: config.baseURL,
        url: config.url,
        allowAbsoluteUrls: config.allowAbsoluteUrls,
        params: config.params
      })
    );
    let response: AxiosResponse = {
      data: status < 400 ? { ok: true } : { message: 'Not found' },
      status,
      statusText: status < 400 ? 'OK' : 'Not Found',
      headers: {},
      config,
      request: {}
    };
    if (status >= 400) {
      throw new AxiosError(
        `Request failed with status code ${status}`,
        AxiosError.ERR_BAD_REQUEST,
        config,
        {},
        response
      );
    }
    return response;
  };
  return { urls, adapter };
};

let captureError = async (request: () => Promise<unknown>) => {
  try {
    await request();
  } catch (error) {
    return error;
  }
  throw new Error('Expected the request to fail');
};

let expectOriginMismatch = (error: unknown) => {
  expect(error).toBeInstanceOf(SlateError);
  expect((error as SlateError).data.baggage?.serviceError).toMatchObject({
    reason: 'request_url_origin_mismatch'
  });
};

describe('createAuthenticatedAxios', () => {
  it('sets auth and JSON headers while preserving caller headers', () => {
    let client = createAuthenticatedAxios({
      baseURL: 'https://example.test',
      authHeader: {
        value: 'Bearer token'
      },
      headers: {
        Accept: 'application/json'
      }
    });

    expect(client.defaults.baseURL).toBe('https://example.test');
    expect(client.defaults.headers.Authorization).toBe('Bearer token');
    expect(client.defaults.headers['Content-Type']).toBe('application/json');
    expect(client.defaults.headers.Accept).toBe('application/json');
  });

  it('allows custom auth header names and disabling content type defaults', () => {
    let client = createAuthenticatedAxios({
      authHeader: {
        name: 'X-API-Key',
        value: 'secret'
      },
      contentType: false
    });

    expect(client.defaults.headers['X-API-Key']).toBe('secret');
    expect(client.defaults.headers['Content-Type']).toBeUndefined();
  });
});

describe('allowAbsoluteUrls defaults', () => {
  it('disables absolute URLs when baseURL is set', () => {
    let client = createAxios({ baseURL: 'https://example.test' });
    expect(client.defaults.allowAbsoluteUrls).toBe(false);
  });

  it('disables absolute URLs for authenticated clients with baseURL', () => {
    let client = createAuthenticatedAxios({
      baseURL: 'https://example.test',
      authHeader: { value: 'Bearer token' }
    });
    expect(client.defaults.allowAbsoluteUrls).toBe(false);
  });

  it('defaults to false when allowAbsoluteUrls is explicitly undefined', () => {
    let client = createAxios({
      baseURL: 'https://example.test',
      allowAbsoluteUrls: undefined
    });
    expect(client.defaults.allowAbsoluteUrls).toBe(false);
  });

  it('preserves explicit allowAbsoluteUrls: true', () => {
    let client = createAxios({ baseURL: 'https://example.test', allowAbsoluteUrls: true });
    expect(client.defaults.allowAbsoluteUrls).toBe(true);
  });

  it('leaves allowAbsoluteUrls undefined without baseURL', () => {
    let client = createAxios();
    expect(client.defaults.allowAbsoluteUrls).toBeUndefined();
  });
});

describe('requestAxios helpers', () => {
  it('returns full responses or response data', async () => {
    let response = {
      config: {} as AxiosResponse<{ ok: boolean }>['config'],
      data: { ok: true },
      headers: {},
      status: 200,
      statusText: 'OK'
    };

    await expect(
      requestAxios(
        'get thing',
        async () => response,
        error => error
      )
    ).resolves.toBe(response);
    await expect(
      requestAxiosData(
        'get thing',
        async () => response,
        error => error
      )
    ).resolves.toEqual({ ok: true });
  });

  it('maps failures with the operation name', async () => {
    let upstream = new Error('upstream failed');
    let mapped = new Error('mapped failure');
    let seenOperation: string | undefined;

    await expect(
      requestAxiosData(
        'create thing',
        async () => {
          throw upstream;
        },
        (_error, operation) => {
          seenOperation = operation;
          return mapped;
        }
      )
    ).rejects.toBe(mapped);

    expect(seenOperation).toBe('create thing');
  });
});

describe('request URLs on baseURL clients', () => {
  it.each([
    [BASE, 'items', { page: 2 }, `${BASE}/items?page=2`],
    [BASE, '/items', { page: 2 }, `${BASE}/items?page=2`],
    [`${BASE}/`, 'items', undefined, `${BASE}/items`],
    [`${BASE}/`, '/items/42', { q: 'a b' }, `${BASE}/items/42?q=a+b`]
  ])('joins %s + %s onto the base path', async (baseURL, url, params, expected) => {
    let { urls, adapter } = createRecorder();
    let client = createAxios({ baseURL, adapter });

    await runWithContext(createContext(), () => client.get(url, { params }));

    expect(urls).toEqual([expected]);
  });

  it.each([
    [`${BASE}/items?page=2`, undefined, `${BASE}/items?page=2`],
    [`${BASE}/items`, { page: 3 }, `${BASE}/items?page=3`],
    [
      'https://api.example.test/v2/other?cursor=abc',
      undefined,
      'https://api.example.test/v2/other?cursor=abc'
    ],
    ['HTTPS://API.EXAMPLE.TEST/v1/items', undefined, `${BASE}/items`],
    ['https://api.example.test:443/v1/items', undefined, `${BASE}/items`]
  ])('requests same-origin absolute URL %s once, without doubling', async (url, params, expected) => {
    let { urls, adapter } = createRecorder();
    let client = createAxios({ baseURL: BASE, adapter });

    await runWithContext(createContext(), () => client.get(url, { params }));

    expect(urls).toEqual([expected]);
  });

  it.each([
    'https://evil.test/x',
    '//evil.test/x',
    'http://api.example.test/v1/items',
    'https://u:p@api.example.test/v1/items',
    'https://u@api.example.test/v1/items',
    'https://api.example.test.evil.test/x',
    'https://api.example.test:8443/v1/items',
    'file:///etc/passwd'
  ])('rejects %s before sending a request', async url => {
    let { urls, adapter } = createRecorder();
    let client = createAxios({ baseURL: BASE, adapter });
    let context = createContext();

    let error = await runWithContext(context, () => captureError(() => client.get(url)));

    expectOriginMismatch(error);
    expect(urls).toEqual([]);
    expect(context.getHttpTraces()).toEqual([]);
  });

  it('rejects cross-origin URLs passed through request config', async () => {
    let { urls, adapter } = createRecorder();
    let client = createAxios({ baseURL: BASE, adapter });

    let error = await runWithContext(createContext(), () =>
      captureError(() =>
        client.request({ method: 'post', url: 'https://evil.test/x', data: {} })
      )
    );

    expectOriginMismatch(error);
    expect(urls).toEqual([]);
  });

  it('passes cross-origin URLs through with a per-request allowAbsoluteUrls opt-out', async () => {
    let { urls, adapter } = createRecorder();
    let client = createAxios({ baseURL: BASE, adapter });

    await runWithContext(createContext(), () =>
      client.get('https://files.example.test/download?id=1', { allowAbsoluteUrls: true })
    );

    expect(urls).toEqual(['https://files.example.test/download?id=1']);
  });

  it('passes cross-origin URLs through with an instance-level allowAbsoluteUrls opt-out', async () => {
    let { urls, adapter } = createRecorder();
    let client = createAxios({ baseURL: BASE, allowAbsoluteUrls: true, adapter });

    await runWithContext(createContext(), async () => {
      await client.get('https://files.example.test/download?id=1');
      await client.get('/items');
    });

    expect(urls).toEqual(['https://files.example.test/download?id=1', `${BASE}/items`]);
  });

  it('uses absolute URLs as is without a baseURL', async () => {
    let { urls, adapter } = createRecorder();
    let client = createAxios({ adapter });

    await runWithContext(createContext(), () =>
      client.get('https://other.example.test/x', { params: { a: 1 } })
    );

    expect(urls).toEqual(['https://other.example.test/x?a=1']);
  });

  it('applies the same rules to createAuthenticatedAxios clients', async () => {
    let { urls, adapter } = createRecorder();
    let adapted: unknown[] = [];
    let client = createAuthenticatedAxios({
      baseURL: BASE,
      authHeader: { value: 'Bearer token' },
      adapter,
      errorAdapter: error => {
        adapted.push(error);
        return error;
      }
    });

    let error = await runWithContext(createContext(), async () => {
      await client.get('/items', { params: { page: 1 } });
      await client.get(`${BASE}/items?page=2`);
      return captureError(() => client.get('https://evil.test/items?page=3'));
    });

    expect(urls).toEqual([`${BASE}/items?page=1`, `${BASE}/items?page=2`]);
    expectOriginMismatch(error);
    expect(adapted).toEqual([error]);
  });
});

describe('request URLs in errors and traces', () => {
  it.each([
    ['/items/42', `${BASE}/items/42`],
    ['items/42', `${BASE}/items/42`],
    [`${BASE}/items?page=2`, `${BASE}/items?page=2`]
  ])('reports the requested URL for %s', async (url, expected) => {
    let { urls, adapter } = createRecorder(404);
    let client = createAxios({ baseURL: BASE, adapter });
    let context = createContext();

    let error = await runWithContext(context, () => captureError(() => client.get(url)));

    expect(urls).toEqual([expected]);
    expect(error).toBeInstanceOf(SlateError);
    expect((error as SlateError).data.upstream).toMatchObject({
      status: 404,
      method: 'GET',
      url: expected
    });
    expect(context.getHttpTraces().map(trace => trace.request.url)).toEqual([expected]);
  });

  it('reports the requested URL in traces for successful requests', async () => {
    let { urls, adapter } = createRecorder();
    let client = createAxios({ baseURL: BASE, adapter });
    let context = createContext();

    await runWithContext(context, async () => {
      await client.get('/items');
      await client.get(`${BASE}/items?page=2`);
    });

    expect(urls).toEqual([`${BASE}/items`, `${BASE}/items?page=2`]);
    expect(context.getHttpTraces().map(trace => trace.request.url)).toEqual(urls);
  });
});
