import { createLocalSlateTestClient } from '@slates/test';
import type { SlateRuntimeInfo } from 'slates';
import { describe, expect, it } from 'vitest';
import { auth } from './auth';
import { provider } from './index';

describe('Metorial Admin auth', () => {
  let getApiKey = () => {
    let apiKey = auth.authStack.find(method => method.key === 'api_key') as
      | { getOutput: (ctx: any) => Promise<any> }
      | undefined;
    expect(apiKey).toBeDefined();
    return apiKey!;
  };

  let getAuthorizationUrl = (runtimeInfo?: SlateRuntimeInfo) =>
    createLocalSlateTestClient({
      slate: provider,
      state: { runtimeInfo }
    }).getAuthorizationUrl({
      authenticationMethodId: 'oauth',
      redirectUri: 'http://localhost:1234/callback',
      state: 'state-123',
      input: {},
      clientId: 'client-123',
      clientSecret: 'secret-123',
      scopes: ['openid']
    });

  it('keeps OAuth as the first auth method and adds API key as an alternative', () => {
    expect(auth.authStack.map(method => method.key)).toEqual(['oauth', 'api_key']);
  });

  it('creates API key auth output with the shared bearer token shape', async () => {
    let result = await getApiKey().getOutput({
      input: {
        apiKey: 'metorial-api-key'
      }
    });

    expect(result.output).toEqual({
      token: 'metorial-api-key'
    });
  });

  it('saves a custom API URL with the API key it was entered with', async () => {
    let getOutput = async (customApiUrl: string) =>
      (await getApiKey().getOutput({ input: { apiKey: 'metorial-api-key', customApiUrl } }))
        .output;

    expect(await getOutput(' https://metorial.example.test/v1/ ')).toEqual({
      token: 'metorial-api-key',
      customApiUrl: 'https://metorial.example.test/v1'
    });
    expect(await getOutput('')).toEqual({ token: 'metorial-api-key' });
    await expect(getOutput('metorial.example.test')).rejects.toMatchObject({
      message: expect.stringContaining('Invalid Metorial API URL')
    });
  });

  it('uses S256 PKCE for authorization URLs', async () => {
    let result = await getAuthorizationUrl({
      metorial: { apiUrl: 'https://api.metorial.test' }
    });
    let url = new URL(result.authorizationUrl);

    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('code_challenge')).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(result.callbackState?.codeVerifier).toMatch(/^[A-Za-z0-9_-]+$/);
  });

  // Contract test: live E2E cannot drive the OAuth redirect or inject the host environment.
  it('sends OAuth to the API URL of the Metorial environment running the slate', async () => {
    let result = await getAuthorizationUrl({
      metorial: { apiUrl: 'https://api-eu1.metorial.test/' }
    });
    let url = new URL(result.authorizationUrl);

    expect(`${url.origin}${url.pathname}`).toBe(
      'https://api-eu1.metorial.test/oauth/authorize'
    );
    expect(result.callbackState).toEqual({ codeVerifier: expect.any(String) });
  });

  it('keeps the path and protocol of the API URL', async () => {
    let result = await getAuthorizationUrl({
      metorial: { apiUrl: 'http://metorial.example.test/v1', environment: 'production' }
    });
    let url = new URL(result.authorizationUrl);

    expect(`${url.origin}${url.pathname}`).toBe(
      'http://metorial.example.test/v1/oauth/authorize'
    );
  });

  it('fails when the environment provides no API URL', async () => {
    await expect(getAuthorizationUrl()).rejects.toMatchObject({
      message: expect.stringContaining('does not know the API URL')
    });
  });
});
