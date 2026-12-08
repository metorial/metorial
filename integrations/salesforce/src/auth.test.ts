import { createAxios, getDiscoveryCredentialsSchema, getDiscoveryInputSchema } from 'slates';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  auth,
  resolveSalesforceOAuthBaseUrl,
  resolveSalesforceOAuthConfig,
  salesforceOAuthCredentialsSchema,
  salesforceOAuthInputSchema
} from './auth';

let httpMocks = vi.hoisted(() => ({
  post: vi.fn()
}));

vi.mock('slates', async importOriginal => {
  let actual = await importOriginal<typeof import('slates')>();
  return {
    ...actual,
    createAxios: vi.fn((config?: { baseURL?: string }) => ({
      post: (...args: unknown[]) => httpMocks.post(config, ...args)
    }))
  };
});

let oauthMethod = () => auth.authStack.find(m => m.type === 'auth.oauth') as any;

describe('Salesforce OAuth target resolution', () => {
  beforeEach(() => {
    httpMocks.post.mockReset();
    vi.mocked(createAxios).mockClear();
  });

  it('uses production by default', () => {
    expect(resolveSalesforceOAuthBaseUrl({})).toBe('https://login.salesforce.com');
  });

  it('uses sandbox from profile config', () => {
    expect(resolveSalesforceOAuthBaseUrl({ environment: 'sandbox' })).toBe(
      'https://test.salesforce.com'
    );
  });

  it('uses normalized custom domains from profile config', () => {
    expect(
      resolveSalesforceOAuthBaseUrl({
        environment: 'custom',
        customDomain: 'https://acme.my.salesforce.com/setup'
      })
    ).toBe('https://acme.my.salesforce.com');
  });

  it('preserves apiVersion while resolving OAuth config', () => {
    expect(
      resolveSalesforceOAuthConfig({
        apiVersion: 'v61.0',
        environment: 'sandbox'
      })
    ).toEqual({
      apiVersion: 'v61.0',
      environment: 'sandbox'
    });
  });

  it('validates credentialsSchema and versioned inputSchema', () => {
    let method = oauthMethod();

    expect(
      salesforceOAuthCredentialsSchema.safeParse({ environment: 'production' }).success
    ).toBe(true);
    expect(salesforceOAuthCredentialsSchema.safeParse({ environment: 'custom' }).success).toBe(
      false
    );
    expect(
      salesforceOAuthCredentialsSchema.safeParse({
        environment: 'custom',
        customDomain: 'acme'
      }).success
    ).toBe(true);

    // v1 input ({}) and v2 input both parse cleanly
    expect(salesforceOAuthInputSchema.parse({})).toEqual({});
    expect(salesforceOAuthInputSchema.parse({ environment: 'sandbox' })).toEqual({
      environment: 'sandbox'
    });
    expect(
      salesforceOAuthInputSchema.parse({ environment: 'custom', customDomain: 'acme' })
    ).toEqual({
      environment: 'custom',
      customDomain: 'acme'
    });
    expect(salesforceOAuthInputSchema.safeParse({ environment: 'custom' }).success).toBe(
      false
    );

    // Discovery exposes latest v2 schema
    let discoveredInput = z.toJSONSchema(getDiscoveryInputSchema(method)) as Record<
      string,
      any
    >;
    expect(discoveredInput.required).toEqual(['environment']);
    let discoveredCreds = z.toJSONSchema(getDiscoveryCredentialsSchema(method)!) as Record<
      string,
      any
    >;
    expect(discoveredCreds.required).toEqual(['environment']);

    expect(method.inputInheritance).toEqual([
      {
        id: 'environment',
        sources: [
          {
            from: 'config',
            fields: { environment: 'environment', customDomain: 'customDomain' },
            requiredSourceFields: ['environment']
          },
          {
            from: 'credentials',
            fields: { environment: 'environment', customDomain: 'customDomain' },
            requiredSourceFields: ['environment']
          }
        ]
      }
    ]);
  });

  it('resolves getAuthorizationUrl from ctx.input with fallback to ctx.config and production', async () => {
    let method = oauthMethod();
    let baseCtx = {
      redirectUri: 'https://example.test/callback',
      state: 'state-1',
      clientId: 'client-id',
      clientSecret: 'client-secret',
      scopes: ['api']
    };

    // v2 input when ctx.config is empty
    let sandboxRes = await method.getAuthorizationUrl({
      ...baseCtx,
      config: {},
      input: { environment: 'sandbox' }
    });
    expect(new URL(sandboxRes.url).origin).toBe('https://test.salesforce.com');

    // ctx.input takes priority over ctx.config
    let customRes = await method.getAuthorizationUrl({
      ...baseCtx,
      config: { environment: 'sandbox' },
      input: { environment: 'custom', customDomain: 'acme.my' }
    });
    expect(new URL(customRes.url).origin).toBe('https://acme.my.salesforce.com');

    // v1 empty input falls back to ctx.config
    let v1ConfigFallback = await method.getAuthorizationUrl({
      ...baseCtx,
      config: { environment: 'sandbox' },
      input: {}
    });
    expect(new URL(v1ConfigFallback.url).origin).toBe('https://test.salesforce.com');

    // v1 empty input + empty config defaults to production
    let v1Default = await method.getAuthorizationUrl({
      ...baseCtx,
      config: {},
      input: {}
    });
    expect(new URL(v1Default.url).origin).toBe('https://login.salesforce.com');
  });

  it('uses ctx.input in handleCallback and handleTokenRefresh with v1 fallback', async () => {
    let method = oauthMethod();

    httpMocks.post.mockResolvedValueOnce({
      data: {
        access_token: 'tok-1',
        refresh_token: 'ref-1',
        instance_url: 'https://cs1.salesforce.com'
      }
    });

    await method.handleCallback({
      code: 'auth-code',
      state: 'state-1',
      redirectUri: 'https://example.test/callback',
      clientId: 'client-id',
      clientSecret: 'client-secret',
      scopes: ['api'],
      callbackState: { codeVerifier: 'verifier-123' },
      config: {},
      input: { environment: 'sandbox' }
    });

    expect(createAxios).toHaveBeenLastCalledWith({ baseURL: 'https://test.salesforce.com' });

    httpMocks.post.mockResolvedValueOnce({
      data: {
        access_token: 'tok-2',
        instance_url: 'https://acme.my.salesforce.com'
      }
    });

    await method.handleTokenRefresh({
      output: {
        token: 'tok-1',
        refreshToken: 'ref-1',
        instanceUrl: 'https://acme.my.salesforce.com'
      },
      clientId: 'client-id',
      clientSecret: 'client-secret',
      scopes: ['api'],
      config: { environment: 'custom', customDomain: 'acme' },
      input: {}
    });

    expect(createAxios).toHaveBeenLastCalledWith({
      baseURL: 'https://acme.my.salesforce.com'
    });
  });
});
