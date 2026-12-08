import { SLATES_PROTOCOL_VERSION, SlatesProviderProtoHandlerManager } from '@slates/proto';
import {
  defineVersionedSchema,
  Slate,
  SlateAuth,
  SlateConfig,
  SlateSpecification,
  SlateTool
} from '@slates/provider';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createProviderHandler } from './index';

let initManager = async (slate: Slate<any, any>) => {
  let manager = await createProviderHandler(slate, []).run();

  await SlatesProviderProtoHandlerManager.handleInput(manager, {
    jsonrpc: '2.0',
    method: 'slates/hello',
    params: { protocol: SLATES_PROTOCOL_VERSION }
  });
  await SlatesProviderProtoHandlerManager.handleInput(manager, {
    jsonrpc: '2.0',
    method: 'slates/participant.set',
    params: { participants: [] }
  });

  return manager;
};

describe('provider-handler versioned schemas and inheritance', () => {
  let envSchema = z.enum(['production', 'sandbox', 'custom']);

  let refineCustomDomain = (
    value: { environment?: 'production' | 'sandbox' | 'custom'; customDomain?: string },
    ctx: z.RefinementCtx
  ) => {
    if (value.environment === 'custom' && !value.customDomain?.trim()) {
      ctx.addIssue({
        code: 'custom',
        path: ['customDomain'],
        message: 'customDomain is required when environment is custom'
      });
    }
  };

  let configBase = z.object({
    environment: envSchema.optional(),
    customDomain: z.string().optional(),
    apiVersion: z.string()
  });

  let configV1 = z
    .object({
      environment: envSchema.default('production'),
      customDomain: z.string().optional(),
      apiVersion: z.string().default('v62.0')
    })
    .superRefine(refineCustomDomain);

  let configV2 = z
    .object({
      environment: envSchema,
      customDomain: z.string().optional(),
      apiVersion: z.string().default('v62.0')
    })
    .superRefine(refineCustomDomain);

  let authInputBase = z.object({
    environment: envSchema.optional(),
    customDomain: z.string().optional()
  });

  let authInputV1 = z.object({});

  let authInputV2 = z
    .object({
      environment: envSchema,
      customDomain: z.string().optional()
    })
    .superRefine(refineCustomDomain);

  let credentialsSchema = z
    .object({
      environment: envSchema,
      customDomain: z.string().optional()
    })
    .superRefine(refineCustomDomain);

  let createTestSlate = () => {
    let getAuthorizationUrl = vi.fn(async (ctx: any) => ({
      url: `https://example.com/auth?env=${ctx.input.environment ?? 'default'}`
    }));
    let handleCallback = vi.fn(async (ctx: any) => ({
      output: { token: `tok-${ctx.input.environment ?? 'default'}` }
    }));
    let handleTokenRefresh = vi.fn(async (ctx: any) => ({
      output: { token: `refreshed-${ctx.input.environment ?? 'default'}` }
    }));
    let getProfile = vi.fn(async (ctx: any) => ({
      profile: { env: ctx.input.environment ?? 'default' }
    }));
    let getOutput = vi.fn(async (ctx: any) => ({
      output: { token: `manual-${ctx.input.environment ?? 'default'}` }
    }));

    let slateConfig = SlateConfig.create(
      defineVersionedSchema(configBase).versions([configV1, configV2])
    ).inheritFrom([
      {
        id: 'environment',
        sources: [
          {
            from: 'credentials',
            fields: { environment: 'environment', customDomain: 'customDomain' },
            requiredSourceFields: ['environment']
          }
        ]
      }
    ]);

    let slateAuth = SlateAuth.create()
      .output(z.object({ token: z.string() }))
      .addOauth({
        type: 'auth.oauth',
        key: 'oauth',
        name: 'OAuth',
        scopes: [],
        credentialsSchema,
        inputSchema: defineVersionedSchema(authInputBase).versions([authInputV1, authInputV2]),
        inputInheritance: [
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
        ],
        getAuthorizationUrl,
        handleCallback,
        handleTokenRefresh,
        getProfile
      })
      .addTokenAuth({
        type: 'auth.token',
        key: 'token',
        name: 'Token',
        inputSchema: defineVersionedSchema(authInputBase).versions([authInputV1, authInputV2]),
        getOutput
      });

    let spec = SlateSpecification.create({
      key: 'test-versioned',
      name: 'Test Versioned',
      config: slateConfig,
      auth: slateAuth
    });

    let echoConfigTool = SlateTool.create(spec, {
      key: 'echo_config',
      name: 'Echo Config'
    })
      .input(z.object({}))
      .output(z.object({ config: z.record(z.string(), z.any()) }))
      .handleInvocation(async ctx => ({
        output: { config: ctx.config },
        message: 'ok'
      }))
      .build();

    let slate = Slate.create({
      spec,
      tools: [echoConfigTool],
      triggers: []
    });

    return {
      slate,
      spies: { getAuthorizationUrl, handleCallback, handleTokenRefresh, getProfile, getOutput }
    };
  };

  it('exposes latest config schema and inheritance rules on slates/config.schema.get', async () => {
    let { slate } = createTestSlate();
    let manager = await initManager(slate);

    let res = (await SlatesProviderProtoHandlerManager.handleInput(manager, {
      jsonrpc: '2.0',
      id: '1',
      method: 'slates/config.schema.get',
      params: {}
    })) as any;

    expect(res.result.schema.required).toContain('environment');
    expect(res.result.schema.properties.environment).not.toHaveProperty('default');
    expect(res.result.inheritance).toEqual([
      {
        id: 'environment',
        sources: [
          {
            from: 'credentials',
            fields: { environment: 'environment', customDomain: 'customDomain' },
            requiredSourceFields: ['environment']
          }
        ]
      }
    ]);
  });

  it('omits inheritance on slates/config.schema.get when none are declared', async () => {
    let spec = SlateSpecification.create({
      key: 'plain',
      name: 'Plain',
      config: SlateConfig.create(z.object({})),
      auth: SlateAuth.create().output(z.object({}))
    });
    let slate = Slate.create({ spec, tools: [], triggers: [] });
    let manager = await initManager(slate);

    let res = (await SlatesProviderProtoHandlerManager.handleInput(manager, {
      jsonrpc: '2.0',
      id: '1',
      method: 'slates/config.schema.get',
      params: {}
    })) as any;

    expect(res.result).not.toHaveProperty('inheritance');
  });

  it('exposes latest inputSchema, credentialsSchema, and inputInheritance on auth discovery', async () => {
    let { slate } = createTestSlate();
    let manager = await initManager(slate);

    let listRes = (await SlatesProviderProtoHandlerManager.handleInput(manager, {
      jsonrpc: '2.0',
      id: '1',
      method: 'slates/auth.methods.list',
      params: {}
    })) as any;

    let oauthMethod = listRes.result.authenticationMethods.find((m: any) => m.id === 'oauth');
    expect(oauthMethod.inputSchema.required).toEqual(['environment']);
    expect(oauthMethod.credentialsSchema.required).toEqual(['environment']);
    expect(oauthMethod.inputInheritance).toHaveLength(1);
    expect(oauthMethod.inputInheritance[0].sources.map((s: any) => s.from)).toEqual([
      'config',
      'credentials'
    ]);

    let tokenMethod = listRes.result.authenticationMethods.find((m: any) => m.id === 'token');
    expect(tokenMethod).not.toHaveProperty('credentialsSchema');
    expect(tokenMethod).not.toHaveProperty('inputInheritance');

    let getRes = (await SlatesProviderProtoHandlerManager.handleInput(manager, {
      jsonrpc: '2.0',
      id: '2',
      method: 'slates/auth.method.get',
      params: { authenticationMethodId: 'oauth' }
    })) as any;

    expect(getRes.result.authenticationMethod).toEqual(oauthMethod);
  });

  it('accepts v1 and v2 configs in slates/config.set and slates/config.changed', async () => {
    let { slate } = createTestSlate();
    let manager = await initManager(slate);

    let v1Changed = (await SlatesProviderProtoHandlerManager.handleInput(manager, {
      jsonrpc: '2.0',
      id: '1',
      method: 'slates/config.changed',
      params: { previousConfig: null, newConfig: {} }
    })) as any;
    expect(v1Changed.result).toEqual({
      success: true,
      config: { environment: 'production', apiVersion: 'v62.0' }
    });

    let v2Changed = (await SlatesProviderProtoHandlerManager.handleInput(manager, {
      jsonrpc: '2.0',
      id: '2',
      method: 'slates/config.changed',
      params: {
        previousConfig: { environment: 'production', apiVersion: 'v62.0' },
        newConfig: { environment: 'sandbox', apiVersion: 'v61.0' }
      }
    })) as any;
    expect(v2Changed.result).toEqual({
      success: true,
      config: { environment: 'sandbox', apiVersion: 'v61.0' }
    });

    let invalidChanged = (await SlatesProviderProtoHandlerManager.handleInput(manager, {
      jsonrpc: '2.0',
      id: '3',
      method: 'slates/config.changed',
      params: { previousConfig: null, newConfig: { environment: 'custom' } }
    })) as any;
    expect(invalidChanged.error.code).toBe('input.invalid');

    // v1 config in slates/config.set flows into tool execution
    await SlatesProviderProtoHandlerManager.handleInput(manager, {
      jsonrpc: '2.0',
      method: 'slates/config.set',
      params: { config: {} }
    });
    await SlatesProviderProtoHandlerManager.handleInput(manager, {
      jsonrpc: '2.0',
      method: 'slates/auth.set',
      params: { authenticationMethodId: 'oauth', output: { token: 'tok' } }
    });
    await SlatesProviderProtoHandlerManager.handleInput(manager, {
      jsonrpc: '2.0',
      method: 'slates/session.start',
      params: { sessionId: 'sess-1', state: {} }
    });

    let toolRes = (await SlatesProviderProtoHandlerManager.handleInput(manager, {
      jsonrpc: '2.0',
      id: '4',
      method: 'slates/action.tool.invoke',
      params: { actionId: 'echo_config', input: {} }
    })) as any;
    expect(toolRes.result.output.config).toEqual({
      environment: 'production',
      apiVersion: 'v62.0'
    });
  });

  it('accepts v1 and v2 auth inputs across all OAuth and manual auth handlers and rejects invalid v2', async () => {
    let { slate, spies } = createTestSlate();
    let manager = await initManager(slate);

    let oauthBase = {
      authenticationMethodId: 'oauth',
      redirectUri: 'https://hub.example/cb',
      state: 'st',
      clientId: 'cid',
      clientSecret: 'csec',
      scopes: []
    };

    // v1 input ({}) works in authorization_url, callback, token_refresh, profile, input.changed, output.get
    let authUrlV1 = (await SlatesProviderProtoHandlerManager.handleInput(manager, {
      jsonrpc: '2.0',
      id: '1',
      method: 'slates/auth.authorization_url.get',
      params: { ...oauthBase, input: {} }
    })) as any;
    expect(authUrlV1.result.authorizationUrl).toBe('https://example.com/auth?env=default');

    // v2 input works
    let authUrlV2 = (await SlatesProviderProtoHandlerManager.handleInput(manager, {
      jsonrpc: '2.0',
      id: '2',
      method: 'slates/auth.authorization_url.get',
      params: { ...oauthBase, input: { environment: 'sandbox' } }
    })) as any;
    expect(authUrlV2.result.authorizationUrl).toBe('https://example.com/auth?env=sandbox');

    // invalid v2 input is rejected (does NOT fall back to v1)
    let authUrlInvalid = (await SlatesProviderProtoHandlerManager.handleInput(manager, {
      jsonrpc: '2.0',
      id: '3',
      method: 'slates/auth.authorization_url.get',
      params: { ...oauthBase, input: { environment: 'custom' } }
    })) as any;
    expect(authUrlInvalid.error.code).toBe('input.invalid');

    let cbV1 = (await SlatesProviderProtoHandlerManager.handleInput(manager, {
      jsonrpc: '2.0',
      id: '4',
      method: 'slates/auth.authorization_callback.handle',
      params: { ...oauthBase, code: 'abc', input: {} }
    })) as any;
    expect(cbV1.result.output).toEqual({ token: 'tok-default' });

    let cbV2 = (await SlatesProviderProtoHandlerManager.handleInput(manager, {
      jsonrpc: '2.0',
      id: '5',
      method: 'slates/auth.authorization_callback.handle',
      params: { ...oauthBase, code: 'abc', input: { environment: 'sandbox' } }
    })) as any;
    expect(cbV2.result.output).toEqual({ token: 'tok-sandbox' });

    let refreshV1 = (await SlatesProviderProtoHandlerManager.handleInput(manager, {
      jsonrpc: '2.0',
      id: '6',
      method: 'slates/auth.token_refresh.handle',
      params: {
        authenticationMethodId: 'oauth',
        clientId: 'cid',
        clientSecret: 'csec',
        scopes: [],
        output: { token: 'old' },
        input: {}
      }
    })) as any;
    expect(refreshV1.result.output).toEqual({ token: 'refreshed-default' });

    let profileV2 = (await SlatesProviderProtoHandlerManager.handleInput(manager, {
      jsonrpc: '2.0',
      id: '7',
      method: 'slates/auth.profile.get',
      params: {
        authenticationMethodId: 'oauth',
        scopes: [],
        output: { token: 'tok' },
        input: { environment: 'sandbox' }
      }
    })) as any;
    expect(profileV2.result.profile).toEqual({ env: 'sandbox' });

    let changedValid = (await SlatesProviderProtoHandlerManager.handleInput(manager, {
      jsonrpc: '2.0',
      id: '8',
      method: 'slates/auth.input.changed',
      params: {
        authenticationMethodId: 'oauth',
        previousInput: {},
        newInput: { environment: 'sandbox' }
      }
    })) as any;
    expect(changedValid.result).toEqual({
      success: true,
      input: { environment: 'sandbox' }
    });

    let changedInvalid = (await SlatesProviderProtoHandlerManager.handleInput(manager, {
      jsonrpc: '2.0',
      id: '9',
      method: 'slates/auth.input.changed',
      params: {
        authenticationMethodId: 'oauth',
        previousInput: {},
        newInput: { environment: 'custom' }
      }
    })) as any;
    expect(changedInvalid.error.code).toBe('input.invalid');

    let outputV1 = (await SlatesProviderProtoHandlerManager.handleInput(manager, {
      jsonrpc: '2.0',
      id: '10',
      method: 'slates/auth.output.get',
      params: { authenticationMethodId: 'token', input: {} }
    })) as any;
    expect(outputV1.result.output).toEqual({ token: 'manual-default' });

    let outputV2 = (await SlatesProviderProtoHandlerManager.handleInput(manager, {
      jsonrpc: '2.0',
      id: '11',
      method: 'slates/auth.output.get',
      params: { authenticationMethodId: 'token', input: { environment: 'sandbox' } }
    })) as any;
    expect(outputV2.result.output).toEqual({ token: 'manual-sandbox' });

    expect(spies.getAuthorizationUrl).toHaveBeenCalledTimes(2);
    expect(spies.handleCallback).toHaveBeenCalledTimes(2);
    expect(spies.handleTokenRefresh).toHaveBeenCalledTimes(1);
    expect(spies.getProfile).toHaveBeenCalledTimes(1);
    expect(spies.getOutput).toHaveBeenCalledTimes(2);
  });
});
