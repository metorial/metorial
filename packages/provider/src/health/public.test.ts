import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SlatePublicContext } from '../context/context';
import { runWithContext } from '../context/hook';
import { createPublicHealthCheck, type PublicHealthCheckOptions } from './public';

let testLogger = { debug() {}, error() {}, info() {}, progress() {}, warn() {} } as any;

let routes: Record<string, { status: number; body: string }> = {
  '/ok': { status: 200, body: '{"hello":"world"}' },
  '/unauthorized': { status: 401, body: '{"error":"not_authed"}' },
  '/broken': { status: 502, body: 'bad gateway' },
  '/status-ok': {
    status: 200,
    body: '{"status":{"indicator":"none","description":"All good"}}'
  },
  '/status-minor': {
    status: 200,
    body: '{"status":{"indicator":"minor","description":"Partial outage"}}'
  },
  '/status-html': { status: 200, body: '<html></html>' },
  '/status-missing': { status: 404, body: '' },
  '/slack': {
    status: 200,
    body: '{"status":"active","active_incidents":[{"type":"notice"}]}'
  },
  '/google': {
    status: 200,
    body: JSON.stringify([
      {
        id: 'a',
        status_impact: 'SERVICE_DISRUPTION',
        affected_products: [{ title: 'Google Drive' }]
      },
      {
        id: 'b',
        end: 'x',
        status_impact: 'SERVICE_OUTAGE',
        affected_products: [{ title: 'Gmail' }]
      }
    ])
  }
};

let server: Server;
let base = '';

beforeAll(async () => {
  server = createServer((req, res) => {
    let route = routes[req.url ?? ''];
    if (!route) {
      res.statusCode = 404;
      res.end();
      return;
    }
    res.statusCode = route.status;
    res.end(route.body);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => {
  server.close();
});

let run = (options: PublicHealthCheckOptions) => {
  let context = new SlatePublicContext({}, { key: 'example' } as any, testLogger);
  return runWithContext(context, async () => createPublicHealthCheck(options)(context));
};

describe('createPublicHealthCheck', () => {
  it('is healthy when every probe matches', async () => {
    let result = await run({
      probes: [
        { name: 'public', url: `${base}/ok`, expectStatus: [200], bodyIncludes: 'hello' },
        {
          name: 'auth',
          url: `${base}/unauthorized`,
          expectStatus: [401],
          bodyIncludes: 'not_authed'
        }
      ]
    });

    expect(result?.status).toBe('healthy');
    expect(result?.checks?.map(check => check.status)).toEqual(['healthy', 'healthy']);
  });

  it('is unhealthy on an unexpected status and names the probe', async () => {
    let result = await run({
      probes: [{ name: 'auth', url: `${base}/broken`, expectStatus: [401] }]
    });

    expect(result?.status).toBe('unhealthy');
    expect(result?.message).toContain('auth');
    expect(result?.message).toContain('502');
  });

  it('is unhealthy when the expected body marker is missing', async () => {
    let result = await run({
      probes: [
        {
          name: 'auth',
          url: `${base}/unauthorized`,
          expectStatus: [401],
          bodyIncludes: 'nope'
        }
      ]
    });

    expect(result?.status).toBe('unhealthy');
  });

  it('is unhealthy when the host cannot be reached', async () => {
    let result = await run({
      timeoutMs: 2000,
      probes: [{ name: 'down', url: 'http://127.0.0.1:1/', expectStatus: [200] }]
    });

    expect(result?.status).toBe('unhealthy');
    expect(result?.checks?.[0]?.message).toContain('Request failed');
  });

  it('marks edge probes as shallow', async () => {
    let result = await run({
      probes: [{ name: 'edge', url: `${base}/ok`, expectStatus: [200], depth: 'edge' }]
    });

    expect(result?.status).toBe('healthy');
    expect(result?.checks?.[0]?.message).toContain('shallow');
  });

  it('degrades, but never fails, when the vendor reports an incident', async () => {
    let result = await run({
      probes: [{ name: 'public', url: `${base}/ok`, expectStatus: [200] }],
      status: { format: 'statuspage', url: `${base}/status-minor` }
    });

    expect(result?.status).toBe('degraded');
    expect(result?.message).toContain('Partial outage');
  });

  it('reports the vendor status as a check when healthy', async () => {
    let result = await run({
      probes: [{ name: 'public', url: `${base}/ok`, expectStatus: [200] }],
      status: { format: 'statuspage', url: `${base}/status-ok` }
    });

    expect(result?.status).toBe('healthy');
    expect(result?.checks?.map(check => check.name)).toEqual(['public', 'vendor_status']);
  });

  it.each([
    '/status-html',
    '/status-missing'
  ])('ignores an unusable status page (%s)', async path => {
    let result = await run({
      probes: [{ name: 'public', url: `${base}/ok`, expectStatus: [200] }],
      status: { format: 'statuspage', url: `${base}${path}` }
    });

    expect(result?.status).toBe('healthy');
    expect(result?.checks).toHaveLength(1);
  });

  it('ignores slack notices and only counts incidents', async () => {
    let result = await run({
      probes: [{ name: 'public', url: `${base}/ok`, expectStatus: [200] }],
      status: { format: 'slack', url: `${base}/slack` }
    });

    expect(result?.status).toBe('healthy');
  });

  it('filters the google feed to open incidents of the requested products', async () => {
    let drive = await run({
      probes: [{ name: 'public', url: `${base}/ok`, expectStatus: [200] }],
      status: { format: 'google', url: `${base}/google`, products: ['Google Drive'] }
    });
    let gmail = await run({
      probes: [{ name: 'public', url: `${base}/ok`, expectStatus: [200] }],
      status: { format: 'google', url: `${base}/google`, products: ['Gmail'] }
    });

    expect(drive?.status).toBe('degraded');
    expect(gmail?.status).toBe('healthy');
  });
});
