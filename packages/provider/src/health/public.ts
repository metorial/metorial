import type { SlatesHealthCheckItem, SlatesHealthStatus } from '@slates/proto';
import type { AxiosResponse } from 'axios';
import { createAxios } from '../axios';
import type { SlatePublicContext } from '../context';
import type { SlateHealthCheckHandler, SlateHealthCheckResult } from './index';

export type PublicHealthProbe = {
  name: string;
  url: string;
  method?: 'GET' | 'POST' | 'HEAD';
  headers?: Record<string, string>;
  body?: string;
  expectStatus: number[];
  bodyIncludes?: string;
  // `edge` marks endpoints that are answered by the load balancer or CDN and can stay up while
  // the application behind them is down. A passing edge probe is reported as such.
  depth?: 'app' | 'edge';
};

export type PublicStatusPageFormat =
  | 'statuspage'
  | 'statusio'
  | 'stripe'
  | 'zendesk'
  | 'heroku'
  | 'salesforce'
  | 'slack'
  | 'google';

export type PublicStatusPage = {
  format: PublicStatusPageFormat;
  url: string;
  // Only used by the `google` format, which publishes one feed for every Google product.
  products?: string[];
};

export type PublicHealthCheckOptions = {
  probes: PublicHealthProbe[];
  status?: PublicStatusPage;
  timeoutMs?: number;
};

let MAX_BODY_BYTES = 2_000_000;
let DEFAULT_TIMEOUT_MS = 10_000;

let asRecord = (value: unknown): Record<string, any> =>
  value && typeof value === 'object' ? (value as Record<string, any>) : {};

let describeError = (error: unknown) => {
  let message = error instanceof Error ? error.message : String(error);
  return message.length > 200 ? `${message.slice(0, 200)}…` : message;
};

let runProbe = async (
  probe: PublicHealthProbe,
  timeoutMs: number
): Promise<SlatesHealthCheckItem> => {
  let client = createAxios({
    timeout: timeoutMs,
    maxRedirects: 0,
    maxContentLength: MAX_BODY_BYTES,
    responseType: 'text',
    transformResponse: [data => data],
    validateStatus: () => true
  });

  let response: AxiosResponse<unknown>;
  try {
    response = await client.request({
      method: probe.method ?? 'GET',
      url: probe.url,
      headers: {
        Accept: 'application/json, */*;q=0.5',
        ...(probe.body ? { 'Content-Type': 'application/json' } : {}),
        ...probe.headers
      },
      data: probe.body
    });
  } catch (error) {
    return {
      name: probe.name,
      status: 'unhealthy',
      message: `Request failed: ${describeError(error)}`
    };
  }

  if (!probe.expectStatus.includes(response.status)) {
    return {
      name: probe.name,
      status: 'unhealthy',
      message: `Expected HTTP ${probe.expectStatus.join(' or ')} but received ${response.status}`
    };
  }

  let body = typeof response.data === 'string' ? response.data : '';
  if (probe.bodyIncludes && !body.includes(probe.bodyIncludes)) {
    return {
      name: probe.name,
      status: 'unhealthy',
      message: `HTTP ${response.status} did not contain the expected response body`
    };
  }

  return {
    name: probe.name,
    status: 'healthy',
    message:
      probe.depth === 'edge'
        ? `HTTP ${response.status}; shallow check, only confirms the edge is reachable`
        : `HTTP ${response.status}`
  };
};

let parseJson = (body: string): unknown => {
  try {
    return JSON.parse(body);
  } catch {
    return undefined;
  }
};

type StatusVerdict = { status: SlatesHealthStatus; message: string } | null;

let statusPageParsers: Record<
  PublicStatusPageFormat,
  (data: any, page: PublicStatusPage) => StatusVerdict
> = {
  statuspage: data => {
    let indicator = asRecord(data.status).indicator;
    if (typeof indicator !== 'string') return null;

    let description = asRecord(data.status).description ?? indicator;
    return indicator === 'none' || indicator === 'maintenance'
      ? { status: 'healthy', message: String(description) }
      : { status: 'degraded', message: String(description) };
  },

  statusio: data => {
    let overall = asRecord(asRecord(data.result).status_overall);
    if (typeof overall.status_code !== 'number') return null;

    return overall.status_code === 100
      ? { status: 'healthy', message: String(overall.status ?? 'Operational') }
      : { status: 'degraded', message: String(overall.status ?? 'Degraded') };
  },

  stripe: data => {
    if (typeof data.largestatus !== 'string') return null;

    return data.largestatus === 'up'
      ? { status: 'healthy', message: 'All services are online' }
      : { status: 'degraded', message: String(data.message ?? data.largestatus) };
  },

  zendesk: data => {
    if (!Array.isArray(data.data)) return null;

    return data.data.length === 0
      ? { status: 'healthy', message: 'No active incidents' }
      : { status: 'degraded', message: `${data.data.length} active incident(s)` };
  },

  heroku: data => {
    if (!Array.isArray(data.status)) return null;

    let unhealthy = data.status.filter((s: any) => s?.status !== 'green');
    return unhealthy.length === 0
      ? { status: 'healthy', message: 'All systems green' }
      : {
          status: 'degraded',
          message: `Issues in ${unhealthy.map((s: any) => s.system).join(', ')}`
        };
  },

  salesforce: data => {
    if (typeof data.status !== 'string') return null;

    return data.status === 'OK'
      ? { status: 'healthy', message: 'Instance status OK' }
      : { status: 'degraded', message: `Instance status ${data.status}` };
  },

  slack: data => {
    if (!Array.isArray(data.active_incidents)) return null;

    let incidents = data.active_incidents.filter(
      (incident: any) => incident?.type === 'incident' || incident?.type === 'outage'
    );
    return incidents.length === 0
      ? { status: 'healthy', message: 'No active incidents' }
      : { status: 'degraded', message: `${incidents.length} active incident(s)` };
  },

  google: (data, page) => {
    if (!Array.isArray(data)) return null;

    let products = (page.products ?? []).map(product => product.toLowerCase());
    let open = data.filter(
      incident =>
        incident &&
        !incident.end &&
        incident.status_impact !== 'SERVICE_INFORMATION' &&
        (products.length === 0 ||
          (incident.affected_products ?? []).some((product: any) =>
            products.includes(String(product?.title).toLowerCase())
          ))
    );
    return open.length === 0
      ? { status: 'healthy', message: 'No active incidents' }
      : { status: 'degraded', message: `${open.length} active incident(s)` };
  }
};

// An unreachable or unparseable status page says nothing about the provider, so it yields no item.
let runStatusPage = async (
  page: PublicStatusPage,
  timeoutMs: number
): Promise<SlatesHealthCheckItem | null> => {
  let client = createAxios({
    timeout: timeoutMs,
    maxContentLength: MAX_BODY_BYTES,
    responseType: 'text',
    transformResponse: [data => data],
    validateStatus: () => true
  });

  try {
    let response = await client.get(page.url, { headers: { Accept: 'application/json' } });
    if (response.status !== 200 || typeof response.data !== 'string') return null;

    let data = parseJson(response.data);
    if (data === undefined) return null;

    let verdict = statusPageParsers[page.format](data, page);
    return verdict ? { name: 'vendor_status', ...verdict } : null;
  } catch {
    return null;
  }
};

// A failed probe means the provider cannot be reached the way integrations reach it, so it is
// unhealthy. A vendor-reported incident alone is only ever degraded: status pages cover the
// whole platform and are often unrelated to the API surface this slate uses.
export let createPublicHealthCheck =
  (options: PublicHealthCheckOptions): SlateHealthCheckHandler<SlatePublicContext<{}>> =>
  async (): Promise<SlateHealthCheckResult> => {
    let timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

    let [probeItems, statusItem] = await Promise.all([
      Promise.all(options.probes.map(probe => runProbe(probe, timeoutMs))),
      options.status ? runStatusPage(options.status, timeoutMs) : Promise.resolve(null)
    ]);

    let checks = statusItem ? [...probeItems, statusItem] : probeItems;
    let failed = probeItems.filter(item => item.status === 'unhealthy');

    if (failed.length > 0) {
      return {
        status: 'unhealthy',
        message: failed.map(item => `${item.name}: ${item.message}`).join('; '),
        checks
      };
    }

    if (statusItem && statusItem.status !== 'healthy') {
      return {
        status: 'degraded',
        message: `Reachable, but the vendor reports: ${statusItem.message}`,
        checks
      };
    }

    return { status: 'healthy', message: 'Reachable', checks };
  };
