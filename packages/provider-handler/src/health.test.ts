import { SLATES_PROTOCOL_VERSION, SlatesProviderProtoHandlerManager } from '@slates/proto';
import {
  Slate,
  SlateAuth,
  SlateConfig,
  type SlateHealth,
  SlateSpecification
} from '@slates/provider';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createProviderHandler } from './index';

type Config = { region: string };

let createManager = async (
  health?: SlateHealth<Config, {}>,
  opts: { withoutHealthGetter?: boolean } = {}
) => {
  let spec = SlateSpecification.create({
    key: 'health-test',
    name: 'Health Test',
    config: SlateConfig.create(z.object({ region: z.string() })),
    auth: SlateAuth.create().output(z.object({}))
  });
  let slate = Slate.create({ spec, triggers: [], tools: [], health });
  if (opts.withoutHealthGetter) {
    // Slates built with an older pinned @slates/provider have no `health` getter.
    Object.defineProperty(slate, 'health', { value: undefined });
  }
  let manager = await createProviderHandler(slate, []).run();

  for (let message of [
    { method: 'slates/hello', params: { protocol: SLATES_PROTOCOL_VERSION } },
    {
      method: 'slates/participant.set',
      params: { participants: [{ type: 'hub', id: 'hub', name: 'Hub' }] }
    }
  ]) {
    await SlatesProviderProtoHandlerManager.handleInput(manager, {
      jsonrpc: '2.0',
      ...message
    } as any);
  }

  return manager;
};

let startSession = async (manager: SlatesProviderProtoHandlerManager) => {
  for (let message of [
    { method: 'slates/config.set', params: { config: { region: 'eu' } } },
    { method: 'slates/session.start', params: { sessionId: 'session', state: {} } }
  ]) {
    await SlatesProviderProtoHandlerManager.handleInput(manager, {
      jsonrpc: '2.0',
      ...message
    } as any);
  }
};

let request = (manager: SlatesProviderProtoHandlerManager, method: string) =>
  SlatesProviderProtoHandlerManager.handleInput(manager, {
    jsonrpc: '2.0',
    id: 'request',
    method,
    params: {}
  } as any);

describe('health checks', () => {
  it('advertises only the checks the slate implements', async () => {
    let none = await createManager();
    let both = await createManager({
      check: async () => {},
      publicCheck: async () => {}
    });

    expect(await request(none, 'slates/provider.capabilities.get')).toMatchObject({
      result: { capabilities: { provider: { healthCheck: false, publicHealthCheck: false } } }
    });
    expect(await request(both, 'slates/provider.capabilities.get')).toMatchObject({
      result: { capabilities: { provider: { healthCheck: true, publicHealthCheck: true } } }
    });
  });

  it('runs the authenticated check with the session config', async () => {
    let manager = await createManager({
      check: async ctx => ({
        status: 'degraded',
        message: `region ${ctx.config.region}`,
        checks: [{ name: 'api', status: 'degraded' }]
      })
    });
    await startSession(manager);

    expect(await request(manager, 'slates/health.check')).toMatchObject({
      result: {
        status: 'degraded',
        message: 'region eu',
        checks: [{ name: 'api', status: 'degraded' }]
      }
    });
  });

  it('reports healthy when a check resolves without a result', async () => {
    let manager = await createManager({ check: async () => {}, publicCheck: async () => {} });
    await startSession(manager);

    expect(await request(manager, 'slates/health.check')).toMatchObject({
      result: { status: 'healthy' }
    });
    expect(await request(manager, 'slates/health.public_check')).toMatchObject({
      result: { status: 'healthy' }
    });
  });

  it('runs the public check without a session', async () => {
    let check = async () => {};
    let manager = await createManager({ check, publicCheck: async () => ({ message: 'up' }) });

    expect(await request(manager, 'slates/health.public_check')).toMatchObject({
      result: { status: 'healthy', message: 'up' }
    });
    expect(await request(manager, 'slates/health.check')).toHaveProperty('error');
  });

  it('returns the thrown error when a check fails', async () => {
    let manager = await createManager({
      publicCheck: async () => {
        throw new Error('upstream down');
      }
    });

    expect(await request(manager, 'slates/health.public_check')).toHaveProperty('error');
  });

  it('rejects checks the slate does not implement', async () => {
    let manager = await createManager();
    await startSession(manager);

    expect(await request(manager, 'slates/health.check')).toHaveProperty('error');
    expect(await request(manager, 'slates/health.public_check')).toHaveProperty('error');
  });

  it('supports slates built with a provider that predates health checks', async () => {
    let manager = await createManager(undefined, { withoutHealthGetter: true });

    expect(await request(manager, 'slates/provider.capabilities.get')).toMatchObject({
      result: { capabilities: { provider: { healthCheck: false, publicHealthCheck: false } } }
    });

    await startSession(manager);
    expect(await request(manager, 'slates/health.check')).toMatchObject({
      error: { code: 'request.precondition_failed' }
    });
    expect(await request(manager, 'slates/health.public_check')).toMatchObject({
      error: { code: 'request.precondition_failed' }
    });
  });
});
