import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { downloadPublicFile, isPublicFileReady } from './index';

const { lookup, get } = vi.hoisted(() => ({ lookup: vi.fn(), get: vi.fn() }));
vi.mock('node:dns/promises', () => ({ lookup }));
vi.mock('node:https', () => ({ get }));

const options = { timeoutMs: 1000, maxBytes: 4 };
const url = 'https://files.example/a?signature=secret';
const publicRecord = { address: '93.184.216.34', family: 4 };
const failure = 'Public file download failed.';

function respond(statusCode: number, chunks = ['file'], headers = {}) {
  const response = Object.assign(Readable.from(chunks.map(chunk => Buffer.from(chunk))), {
    statusCode,
    headers,
    complete: true
  });
  get.mockImplementationOnce((_, callback) => {
    callback(response);
    return new EventEmitter();
  });
  return response;
}

beforeEach(() => {
  vi.resetAllMocks();
  lookup.mockResolvedValue([publicRecord]);
});
afterEach(() => {
  vi.useRealTimers();
});

it.each([
  'http://files.example',
  'file:///a',
  'https://user:pass@files.example',
  'https://files.example:8080',
  'https://127.0.0.1',
  'https://[::1]',
  'https://localhost'
])('rejects %s before DNS', async raw => {
  await expect(downloadPublicFile(raw, options)).rejects.toThrow(failure);
  expect(lookup).not.toHaveBeenCalled();
  expect(get).not.toHaveBeenCalled();
});

it.each([
  '127.0.0.1',
  '10.1.1.1',
  '100.64.0.1',
  '169.254.1.2',
  '172.31.0.1',
  '192.168.0.1',
  '224.0.0.1',
  '::1',
  '::ffff:127.0.0.1',
  'fc00::1',
  'fe80::1',
  '2001:db8::1',
  '2002::1'
])('rejects mixed DNS answers containing %s', async address => {
  lookup.mockResolvedValue([publicRecord, { address, family: address.includes(':') ? 6 : 4 }]);
  await expect(downloadPublicFile(url, options)).rejects.toThrow(failure);
  expect(get).not.toHaveBeenCalled();
});

it('pins the address while retaining the TLS name, Host and signed path', async () => {
  respond(200, ['fi', 'le'], { 'content-type': 'application/pdf; charset=binary' });
  const file = await downloadPublicFile(url, options);
  expect(file.buffer.toString()).toBe('file');
  expect(file.mimeType).toBe('application/pdf');
  expect(lookup).toHaveBeenCalledTimes(1);
  expect(get.mock.calls[0]?.[0]).toMatchObject({
    hostname: publicRecord.address,
    servername: 'files.example',
    agent: false,
    headers: { Host: 'files.example' },
    path: '/a?signature=secret'
  });
});

it('restricts provider links before DNS and upgrades legacy links before connecting', async () => {
  const output = { ...options, allowedHosts: ['files.example'], upgradeHttp: true };
  await expect(downloadPublicFile('https://files.example.other.test', output)).rejects.toThrow(
    failure
  );
  expect(lookup).not.toHaveBeenCalled();
  respond(200);
  expect((await downloadPublicFile(url.replace('https:', 'http:'), output)).url).toBe(url);
});

it.each([302, 403, 500])('stops at HTTP %i with a generic error', async status => {
  const response = respond(status, [], { location: 'https://other.example' });
  await expect(downloadPublicFile(url, options)).rejects.toEqual(new Error(failure));
  expect(response.destroyed).toBe(true);
  expect(get).toHaveBeenCalledTimes(1);
});

it('limits both declared and streamed byte counts', async () => {
  for (const headers of [{ 'content-length': '5' }, {}]) {
    const response = respond(200, ['file', '!'], headers);
    await expect(downloadPublicFile(url, options)).rejects.toThrow(failure);
    expect(response.destroyed).toBe(true);
  }
});

it('prevents a late DNS answer from starting a request after timeout', async () => {
  vi.useFakeTimers();
  lookup.mockImplementation(
    () => new Promise(resolve => setTimeout(() => resolve([publicRecord]), 2000))
  );
  const result = expect(downloadPublicFile(url, options)).rejects.toThrow(failure);
  await vi.advanceTimersByTimeAsync(2000);
  await result;
  expect(get).not.toHaveBeenCalled();
});

it('aborts stalled transfers at the deadline', async () => {
  vi.useFakeTimers();
  get.mockReturnValue(new EventEmitter());
  const result = expect(downloadPublicFile(url, options)).rejects.toThrow(failure);
  await vi.advanceTimersByTimeAsync(1000);
  await result;
  expect(get.mock.calls[0]?.[0].signal.aborted).toBe(true);
});

it('rejects compressed content instead of treating it as document bytes', async () => {
  const response = respond(200, ['file'], { 'content-encoding': 'gzip' });
  await expect(downloadPublicFile(url, options)).rejects.toThrow(failure);
  expect(response.destroyed).toBe(true);
});

it.each([
  [200, true],
  [202, false],
  [404, false]
] as const)('checks readiness at HTTP %i without reading the body', async (status, ready) => {
  const response = respond(status);
  expect(await isPublicFileReady(url)).toBe(ready);
  expect(response.destroyed).toBe(true);
  expect(response.readableDidRead).toBe(false);
});

it('applies the same address and redirect checks to readiness requests', async () => {
  lookup.mockResolvedValueOnce([{ address: '10.0.0.1', family: 4 }]);
  await expect(isPublicFileReady(url)).rejects.toThrow(failure);
  expect(get).not.toHaveBeenCalled();
  respond(302);
  await expect(isPublicFileReady(url)).rejects.toThrow(failure);
  expect(get).toHaveBeenCalledTimes(1);
});

it('rejects partial, incomplete and oversized downloads with default limits', async () => {
  respond(206);
  await expect(downloadPublicFile(url)).rejects.toThrow(failure);
  respond(200, ['file'], { 'content-length': '5' });
  await expect(downloadPublicFile(url)).rejects.toThrow(failure);
  respond(200, [], { 'content-length': String(100 * 1024 * 1024 + 1) });
  await expect(downloadPublicFile(url)).rejects.toThrow(failure);
});

it('preserves the full content type and explicit Accept header', async () => {
  respond(200, ['file'], { 'content-type': 'text/plain; charset=utf-8' });
  const file = await downloadPublicFile(url, { accept: 'text/plain' });
  expect(file.contentType).toBe('text/plain; charset=utf-8');
  expect(file.mimeType).toBe('text/plain');
  expect(get.mock.calls[0]?.[0].headers.Accept).toBe('text/plain');
});
