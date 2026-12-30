import { describe, expect, it, vi } from 'vitest';
import {
  linearCalls,
  linearTokenRequests,
  runInContext,
  setLinear
} from './testing/linear-api';

vi.mock('slates', async original => {
  let { withFakeLinear } = await import('./testing/linear-api');
  return withFakeLinear(await original());
});

let { auth } = await import('./auth');
let { linearEvents } = await import('./triggers/events');

let method = (key: string) => auth.authStack.find(m => m.key === key) as any;
let scopesOf = (key: string) => method(key).scopes.map((s: any) => s.scope);
let app = { clientId: 'client-1', clientSecret: 'secret-1' };

let authorize = async (key: string) => {
  let { url } = await method(key).getAuthorizationUrl({
    ...app,
    redirectUri: 'https://example.com/callback',
    state: 'state-1',
    scopes: scopesOf(key)
  });
  return Object.fromEntries(new URL(url).searchParams);
};

// Connects and refreshes once.
let connect = async (key: string) => {
  setLinear({});
  let redirectUri = 'https://example.com/callback';
  let { output } = await runInContext(() =>
    method(key).handleCallback({ ...app, code: 'code-1', redirectUri })
  );
  let refreshed = await runInContext(() => method(key).handleTokenRefresh({ ...app, output }));
  return [output, refreshed.output];
};

let profileOf = async (key: string) => {
  setLinear({
    viewer: {
      id: 'user-1',
      name: 'Example App',
      displayName: 'example',
      email: 'example@example.com',
      avatarUrl: 'https://example.com/app.png',
      organization: { name: 'Acme' }
    }
  });
  let { profile } = await runInContext(() =>
    method(key).getProfile({ output: { token: 'access-1' } })
  );
  return profile;
};

let expiresAt = expect.stringMatching(/^\d{4}-\d\d-\d\dT/);

describe('OAuth', () => {
  it('is offered first, for the person and then for the app', () => {
    expect(auth.authStack.map(m => [m.key, m.name])).toEqual([
      ['oauth', 'OAuth'],
      ['oauth_app', 'OAuth (as the app)'],
      ['api_key', 'API Key']
    ]);
  });

  it('acts as the person who connects', async () => {
    expect(await authorize('oauth')).toEqual({
      client_id: 'client-1',
      redirect_uri: 'https://example.com/callback',
      response_type: 'code',
      scope: 'read,write,issues:create,comments:create,timeSchedule:write,admin',
      state: 'state-1',
      prompt: 'consent'
    });
    expect(await connect('oauth')).toEqual([
      { token: 'access-1', refreshToken: 'refresh-1', expiresAt },
      { token: 'access-2', refreshToken: 'refresh-2', expiresAt }
    ]);
    expect(await profileOf('oauth')).toMatchObject({ id: 'user-1', name: 'example' });
  });

  it('acts as the app, without the scopes Linear refuses for it', async () => {
    expect(await authorize('oauth_app')).toMatchObject({
      actor: 'app',
      scope: 'read,write,issues:create,comments:create,app:assignable,app:mentionable'
    });
  });

  it('refreshes the token of the app and remembers that it is one', async () => {
    expect(await connect('oauth_app')).toEqual([
      { token: 'access-1', refreshToken: 'refresh-1', expiresAt, actor: 'app' },
      { token: 'access-2', refreshToken: 'refresh-2', expiresAt, actor: 'app' }
    ]);
    expect(linearTokenRequests()[1]).toEqual({
      client_id: 'client-1',
      client_secret: 'secret-1',
      grant_type: 'refresh_token',
      refresh_token: 'refresh-1'
    });
  });

  it('names the workspace the app is installed in', async () => {
    expect(await profileOf('oauth_app')).toEqual({
      id: 'user-1',
      email: 'example@example.com',
      name: 'example (Acme)',
      imageUrl: 'https://example.com/app.png'
    });
  });

  it('refuses triggers for the app instead of finding no teams', async () => {
    setLinear({});
    let list = linearEvents.webhook!.autoRegistration!.webhookTargetList;

    await expect(
      runInContext(list, { pageToken: null }, { token: 'access-1', actor: 'app' })
    ).rejects.toThrow('refuses for connections that act as the app');
    expect(linearCalls()).toEqual([]);
  });
});
