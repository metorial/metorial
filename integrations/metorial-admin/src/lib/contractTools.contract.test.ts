import { createLocalSlateTestClient } from '@slates/test';
import type { SlateRuntimeInfo } from 'slates';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_API_VERSION } from '../config';
import { provider } from '../index';
import { contract } from './contractTools';

let LEGACY_SETTINGS = {
  apiUrl: 'https://legacy-config.example.test',
  apiVersion: 'mt_user_configured_version'
};

let introspectionDocs = {
  controllers: [
    {
      id: 'controller_instances',
      name: 'Instances',
      description: 'Instance resources',
      category: 'instance',
      deprecated: false,
      hideInDocs: false
    }
  ],
  types: [],
  endpoints: [
    {
      id: 'endpoint_get_instance',
      controllerId: 'controller_instances',
      method: 'GET',
      name: 'Get instance',
      description: 'Get an instance',
      path: '/dashboard/instances/:instanceId',
      allPaths: [
        {
          path: '/dashboard/instances/:instanceId',
          sdkPath: 'dashboard.instances.get'
        }
      ],
      deprecated: false,
      hideInDocs: false,
      confidential: false
    }
  ]
};

let stubFetch = () => {
  let fetchMock = vi.fn(async (url: string | URL, _init?: RequestInit) => {
    let body = String(url).includes('/metorial/introspect/endpoints')
      ? introspectionDocs
      : { id: 'resource_1' };
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'content-type': 'application/json' }
    });
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
};

let sentRequests = (fetchMock: ReturnType<typeof stubFetch>) =>
  fetchMock.mock.calls.map(([url, init]) => {
    let parsed = new URL(String(url));
    return [
      `${parsed.origin}${parsed.pathname}`,
      (init?.headers as Record<string, string>)['Metorial-Version']
    ] as const;
  });

let createTestClient = (runtimeInfo?: SlateRuntimeInfo, customApiUrl?: string) =>
  createLocalSlateTestClient({
    slate: provider,
    state: {
      config: LEGACY_SETTINGS,
      auth: {
        authenticationMethodId: 'api_key',
        output: {
          token: 'test-token',
          apiUrl: 'https://legacy-auth.example.test',
          customApiUrl
        }
      },
      runtimeInfo
    }
  });

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Metorial API target (contract test: the API accepts any supported version on any regional host, so live E2E cannot observe which URL or version a tool used)', () => {
  it('sends generated tools to the environment API URL with the contract API version', async () => {
    let fetchMock = stubFetch();

    await createTestClient({
      metorial: { apiUrl: 'https://api-eu1.metorial.test/' }
    }).invokeTool('files_get', { file_id: 'file_1', instance_id: 'inst_1' });

    expect(sentRequests(fetchMock)).toEqual([
      ['https://api-eu1.metorial.test/files/file_1', contract.generatedFrom.apiVersion]
    ]);
  });

  it('uses the catalog for provider search and exposes one provider list tool', async () => {
    let fetchMock = stubFetch();

    await createTestClient({
      metorial: { apiUrl: 'https://api.metorial.test' }
    }).invokeTool('providers_list', {
      search: 'github',
      instance_id: 'inst_1'
    });

    expect(sentRequests(fetchMock)).toEqual([
      ['https://api.metorial.test/provider-listings', contract.generatedFrom.apiVersion]
    ]);
    expect(new URL(String(fetchMock.mock.calls[0]?.[0])).searchParams.get('search')).toBe(
      'github'
    );
    expect(contract.tools.some(tool => tool.key.startsWith('providers_listings_'))).toBe(
      false
    );
  });

  it('sends call_endpoint to the environment API URL with the built-in API version', async () => {
    let fetchMock = stubFetch();

    await createTestClient({
      metorial: { apiUrl: 'https://api-us1.metorial.test' }
    }).invokeTool('call_endpoint', {
      method: 'get',
      endpointPath: '/dashboard/instances/:instanceId',
      instanceId: 'inst_1'
    });

    expect(sentRequests(fetchMock)).toEqual([
      ['https://api-us1.metorial.test/metorial/introspect/endpoints', DEFAULT_API_VERSION],
      ['https://api-us1.metorial.test/dashboard/instances/inst_1', DEFAULT_API_VERSION]
    ]);
  });

  it('keeps the path of the environment API URL', async () => {
    let fetchMock = stubFetch();

    await createTestClient({
      metorial: { apiUrl: 'https://metorial.example.test/v1' }
    }).invokeTool('call_endpoint', {
      method: 'get',
      endpointPath: '/dashboard/instances/:instanceId',
      instanceId: 'inst_1'
    });

    expect(sentRequests(fetchMock).map(([url]) => url)).toEqual([
      'https://metorial.example.test/v1/metorial/introspect/endpoints',
      'https://metorial.example.test/v1/dashboard/instances/inst_1'
    ]);
  });

  it.each([
    ['instead of', { metorial: { apiUrl: 'https://api.metorial.test' } }],
    ['without', undefined]
  ])('uses the custom API URL of the connection %s an environment API URL', async (_, runtimeInfo) => {
    let fetchMock = stubFetch();

    await createTestClient(runtimeInfo, 'https://other.example.test/v1').invokeTool(
      'files_get',
      { file_id: 'file_1', instance_id: 'inst_1' }
    );

    expect(sentRequests(fetchMock).map(([url]) => url)).toEqual([
      'https://other.example.test/v1/files/file_1'
    ]);
  });

  it.each([
    'https://api.metorial.com',
    'https://api-eu1.metorial.com/',
    'https://API-US1.METORIAL.COM'
  ])('ignores the custom API URL of a connection on Metorial Cloud (%s)', async apiUrl => {
    let fetchMock = stubFetch();
    let client = createTestClient({ metorial: { apiUrl } }, 'https://other.example.test/v1');
    let origin = new URL(apiUrl).origin;

    await client.invokeTool('files_get', { file_id: 'file_1', instance_id: 'inst_1' });
    await client.invokeTool('call_endpoint', {
      method: 'get',
      endpointPath: '/dashboard/instances/:instanceId',
      instanceId: 'inst_1'
    });

    expect(sentRequests(fetchMock).map(([url]) => url)).toEqual([
      `${origin}/files/file_1`,
      `${origin}/metorial/introspect/endpoints`,
      `${origin}/dashboard/instances/inst_1`
    ]);
  });

  it.each([
    'https://metorial.com.example.test',
    'https://notmetorial.com',
    'https://example.test/api.metorial.com'
  ])('keeps the custom API URL on an installation that only looks like Metorial Cloud (%s)', async apiUrl => {
    let fetchMock = stubFetch();

    await createTestClient(
      { metorial: { apiUrl } },
      'https://other.example.test/v1'
    ).invokeTool('files_get', { file_id: 'file_1', instance_id: 'inst_1' });

    expect(sentRequests(fetchMock).map(([url]) => url)).toEqual([
      'https://other.example.test/v1/files/file_1'
    ]);
  });

  it('sends nothing without an environment API URL, even with saved URL settings', async () => {
    let fetchMock = stubFetch();

    await expect(
      createTestClient().invokeTool('files_get', { file_id: 'file_1', instance_id: 'inst_1' })
    ).rejects.toMatchObject({ message: expect.stringContaining('does not know the API URL') });

    expect(fetchMock).not.toHaveBeenCalled();
  });
});
