import http from 'node:http';
import type { AddressInfo } from 'node:net';
import baseAxios from 'axios';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.METORIAL_EXECUTION_ENV = 'function-bay';
});

// The test server stands in for a public host, so 127.0.0.1 counts as public here.
vi.mock('./publicAddress', async importOriginal => {
  let original = await importOriginal<typeof import('./publicAddress')>();
  return {
    isPublicAddress: (address: string) =>
      address === '127.0.0.1' || original.isPublicAddress(address)
  };
});

import { SlateContext } from '../context/context';
import { runWithContext } from '../context/hook';
import { SlateError } from '../error';
import { isAddressGuardEnabled } from './addressGuard';
import { createAxios } from './index';

let testLogger = { debug() {}, error() {}, info() {}, progress() {}, warn() {} } as any;
let createContext = () => new SlateContext({}, {}, {}, { key: 'example' } as any, testLogger);

let inContext = <T>(run: () => Promise<T>) => runWithContext(createContext(), run);

let captureError = async (run: () => Promise<unknown>) => {
  try {
    await inContext(run);
  } catch (error) {
    return error;
  }
  throw new Error('Expected the request to fail');
};

let expectRefused = (error: unknown) => {
  expect(error).toBeInstanceOf(SlateError);
  expect((error as SlateError).message).toBe('The request URL is not allowed.');
  expect((error as SlateError).data.baggage?.serviceError).toMatchObject({
    reason: 'request_url_not_allowed'
  });
};

let resolvesTo =
  (...addresses: string[]) =>
  (_hostname: string, _options: unknown, callback: (...args: any[]) => void) =>
    callback(
      null,
      addresses.map(address => ({ address, family: address.includes(':') ? 6 : 4 }))
    );

let hits: string[] = [];
let connections = 0;
let origin: string;
let port: number;

let server = http.createServer((request, response) => {
  hits.push(request.url!);

  let target = new URL(request.url!, origin).searchParams.get('to');
  if (target) response.writeHead(302, { location: target });
  response.end('ok');
});

beforeAll(async () => {
  server.on('connection', () => connections++);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as AddressInfo).port;
  origin = `http://127.0.0.1:${port}`;
});

afterEach(() => {
  hits = [];
  connections = 0;
});

afterAll(() => {
  server.closeAllConnections();
  server.close();
});

describe('address guard', () => {
  it('allows public addresses and keeps connections alive', async () => {
    let client = createAxios({ baseURL: origin });

    expect((await inContext(() => client.get('/a'))).data).toBe('ok');
    expect((await inContext(() => client.get('/b'))).data).toBe('ok');

    expect(hits).toEqual(['/a', '/b']);
    expect(connections).toBe(1);
  });

  it('follows redirects to public addresses', async () => {
    let client = createAxios({ baseURL: origin });

    await inContext(() => client.get(`/start?to=${origin}/end`));

    expect(hits.at(-1)).toBe('/end');
  });

  it.each([
    'http://169.254.169.254/latest/meta-data',
    'http://10.0.0.5/',
    'https://10.0.0.5/',
    'http://2130706434/',
    'http://0x0a.0.0.5/',
    'http://[::1]:9001/',
    'http://[::ffff:127.0.0.1]/'
  ])('refuses %s as base URL, absolute URL and redirect', async url => {
    expectRefused(await captureError(() => createAxios({ baseURL: url }).get('/')));
    expectRefused(await captureError(() => createAxios().get(url)));
    expectRefused(await captureError(() => createAxios({ maxRedirects: 0 }).get(url)));
    expectRefused(
      await captureError(() =>
        createAxios({ baseURL: origin }).get(`/start?to=${encodeURIComponent(url)}`)
      )
    );
  });

  it('refuses a name when any of its addresses is private', async () => {
    let lookup = resolvesTo('127.0.0.1', '10.0.0.5');
    let client = createAxios({ httpAgent: new http.Agent({ lookup } as any) });

    expectRefused(await captureError(() => client.get(`http://mixed.test:${port}/`)));
    expect(hits).toEqual([]);
  });

  it('resolves a name once and connects to the checked address', async () => {
    let lookup = vi.fn(resolvesTo('127.0.0.1'));
    let client = createAxios({ httpAgent: new http.Agent({ lookup } as any) });

    await inContext(() => client.get(`http://public.test:${port}/named`));

    expect(hits).toEqual(['/named']);
    expect(lookup).toHaveBeenCalledTimes(1);
  });

  it('supports lookups that return a single address', async () => {
    let answer = '127.0.0.1';
    let lookup = (_hostname: string, _options: unknown, callback: any) =>
      callback(null, answer, 4);
    let client = createAxios({ httpAgent: new http.Agent({ lookup } as any) });

    await inContext(() => client.get(`http://single.test:${port}/single`));
    expect(hits).toEqual(['/single']);

    answer = '10.0.0.5';
    expectRefused(await captureError(() => client.get(`http://other.test:${port}/`)));
  });

  it.each([
    'file:///etc/passwd',
    'data:text/plain,hi',
    'ftp://example.com/'
  ])('refuses %s', async url =>
    expectRefused(await captureError(() => createAxios().get(url))));

  it('ignores proxies, HTTP/2 and refuses sockets', async () => {
    let proxied = createAxios({ proxy: { host: '127.0.0.1', port }, httpVersion: 2 });
    expectRefused(await captureError(() => proxied.get('http://10.0.0.5/')));

    let socket = createAxios({ socketPath: '/var/run/docker.sock' });
    expectRefused(await captureError(() => socket.get('http://example.com/')));

    expect(hits).toEqual([]);
  });

  it('covers plain axios and its instances', async () => {
    expectRefused(await captureError(() => baseAxios.get('http://10.0.0.5/')));

    await expect(baseAxios.create().get('http://10.0.0.5/')).rejects.toThrow(
      'The request URL is not allowed.'
    );
    expect((await baseAxios.create().get(origin)).data).toBe('ok');
  });

  it('covers the fetch adapter', async () => {
    let client = createAxios({ adapter: 'fetch' });

    expectRefused(
      await captureError(() =>
        client.get(`http://localhost.test:${port}/`, {
          httpAgent: new http.Agent({ lookup: resolvesTo('10.0.0.5') } as any)
        })
      )
    );
    expect((await inContext(() => client.get(origin))).data).toBe('ok');
  });

  it('leaves other errors alone', async () => {
    let unused = http.createServer();
    await new Promise<void>(resolve => unused.listen(0, '127.0.0.1', resolve));
    let closedPort = (unused.address() as AddressInfo).port;
    await new Promise(resolve => unused.close(resolve));

    let error = await captureError(() => createAxios().get(`http://127.0.0.1:${closedPort}/`));

    expect((error as SlateError).data.code).toBe('upstream.network_error');
    expect((error as SlateError).data.baggage?.axiosCode).toBe('ECONNREFUSED');
  });
});

describe('isAddressGuardEnabled', () => {
  it.each([
    [{ METORIAL_EXECUTION_ENV: 'function-bay' }, true],
    [{ METORIAL_EXECUTION_ENV: 'function-bay', DEFLECTOR_PROXY_URL: 'http://p' }, false],
    [{ METORIAL_EXECUTION_ENV: 'function-bay', METORIAL_LOCAL_RUNNER_CONFIG: '{}' }, false],
    [{ METORIAL_EXECUTION_ENV: 'knative' }, false],
    [{}, false]
  ])('%j -> %s', (env, enabled) => expect(isAddressGuardEnabled(env)).toBe(enabled));
});
