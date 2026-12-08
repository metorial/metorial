import { describe, expect, expectTypeOf, it } from 'vitest';
import { z } from 'zod';
import {
  getDiscoveryCredentialsSchema,
  getDiscoveryInputSchema,
  parseInput,
  SlateAuth
} from '../auth';
import { SlateConfig } from '../config';
import {
  defineVersionedSchema,
  isVersionedSchema,
  resolveInputSchema,
  VersionedSchema
} from './versionedSchema';

describe('VersionedSchema', () => {
  it('parses multi-version schemas with a shared base type', () => {
    let base = z.object({
      a: z.union([z.string(), z.number()]).optional(),
      b: z.string().optional()
    });

    let v1 = z.object({});
    let v2 = z.object({ a: z.string().optional() });
    let v3 = z.object({ a: z.number(), b: z.string().optional() });

    let versioned = defineVersionedSchema(base).versions([v1, v2, v3]);

    expect(isVersionedSchema(versioned)).toBe(true);
    expect(isVersionedSchema(base)).toBe(false);
    expect(versioned.baseSchema).toBe(base);
    expect(versioned.latestSchema).toBe(v3);
    expect(versioned.currentSchema).toBe(v3);

    let r1 = versioned.parse({});
    expect(r1).toEqual({});
    expectTypeOf(r1).toEqualTypeOf<{ a?: string | number; b?: string }>();

    expect(versioned.parse({ a: 'hello' })).toEqual({ a: 'hello' });
    expect(versioned.parse({ a: 42 })).toEqual({ a: 42 });
    expect(versioned.parse({ a: 42, b: 'world' })).toEqual({ a: 42, b: 'world' });

    expect(versioned.safeParse({ a: true }).success).toBe(false);
  });

  it('enforces compile-time compatibility between versions and base', () => {
    let base = z.object({
      a: z.union([z.string(), z.number()]).optional(),
      b: z.string().optional()
    });

    let wrongType = z.object({ a: z.boolean() });
    let extraKey = z.object({ a: z.number(), c: z.string() });

    defineVersionedSchema(base).versions([
      // @ts-expect-error boolean is not assignable to string | number | undefined
      wrongType
    ]);

    defineVersionedSchema(base).versions([
      // @ts-expect-error extra key c is not declared on base
      extraKey
    ]);

    expect(true).toBe(true);
  });

  it('protects legacy keys from being silently stripped by an all-optional newer version', () => {
    let base = z.object({
      oldKey: z.string().optional(),
      newKey: z.string().optional()
    });

    let v1 = z.object({ oldKey: z.string() });
    let v2 = z.object({ newKey: z.string().optional() });

    let versioned = defineVersionedSchema(base).versions([v1, v2]);

    expect(versioned.parse({ oldKey: 'x' })).toEqual({ oldKey: 'x' });
    expect(versioned.parse({ newKey: 'y' })).toEqual({ newKey: 'y' });
    expect(versioned.parse({})).toEqual({});

    expect(versioned.parse({ oldKey: 'x', extraneous: 123 })).toEqual({ oldKey: 'x' });
    expect(versioned.parse({ newKey: 'y', extraneous: 123 })).toEqual({ newKey: 'y' });

    expect(versioned.safeParse({ oldKey: 123 }).success).toBe(false);
  });

  it('supports superRefine on ZodObject versions without falling back to empty v1 on invalid v2', () => {
    let envSchema = z.enum(['production', 'sandbox', 'custom']);
    let base = z.object({
      environment: envSchema.optional(),
      customDomain: z.string().optional()
    });

    let v1 = z.object({});
    let v2 = z
      .object({
        environment: envSchema,
        customDomain: z.string().optional()
      })
      .superRefine((value, ctx) => {
        if (value.environment === 'custom' && !value.customDomain?.trim()) {
          ctx.addIssue({
            code: 'custom',
            path: ['customDomain'],
            message: 'customDomain is required when environment is custom'
          });
        }
      });

    let versioned = defineVersionedSchema(base).versions([v1, v2]);

    expect(versioned.parse({})).toEqual({});
    expect(versioned.parse({ environment: 'sandbox' })).toEqual({ environment: 'sandbox' });
    expect(versioned.parse({ environment: 'custom', customDomain: 'acme' })).toEqual({
      environment: 'custom',
      customDomain: 'acme'
    });

    let invalid = versioned.safeParse({ environment: 'custom' });
    expect(invalid.success).toBe(false);
    if (!invalid.success) {
      expect(invalid.error.issues[0]?.path).toEqual(['customDomain']);
    }

    expect(versioned.safeParse({ environment: 'bogus' }).success).toBe(false);
  });

  it('outputs only the latest version for JSON Schema discovery', () => {
    let base = z.object({
      a: z.union([z.string(), z.number()]).optional(),
      b: z.string().optional()
    });
    let v1 = z.object({});
    let v2 = z.object({ a: z.string().optional() });
    let v3 = z.object({ a: z.number(), b: z.string().optional() });

    let versioned = defineVersionedSchema(base).versions([v1, v2, v3]);
    let jsonSchema = z.toJSONSchema(versioned.latestSchema) as Record<string, any>;

    expect(jsonSchema.type).toBe('object');
    expect(jsonSchema.anyOf).toBeUndefined();
    expect(jsonSchema.required).toEqual(['a']);
    expect(jsonSchema.properties).toEqual({
      a: { type: 'number' },
      b: { type: 'string' }
    });
  });

  it('wraps plain Zod schemas seamlessly via resolveInputSchema', () => {
    let plain = z.object({ token: z.string() });
    let resolved = resolveInputSchema(plain);

    expect(resolved.baseSchema).toBe(plain);
    expect(resolved.latestSchema).toBe(plain);
    expect(resolved.versions).toEqual([plain]);
    expect(resolved.parse({ token: 'abc' })).toEqual({ token: 'abc' });
    expect(resolved.safeParse({}).success).toBe(false);

    let versioned = new VersionedSchema(plain, [plain]);
    expect(resolveInputSchema(versioned)).toBe(versioned);
  });
});

describe('SlateConfig & SlateAuth integration with VersionedSchema and inheritance', () => {
  it('supports versioned schemas and inheritance on SlateConfig', () => {
    let base = z.object({
      environment: z.enum(['production', 'sandbox']).optional(),
      apiVersion: z.string()
    });
    let v1 = z.object({
      environment: z.enum(['production', 'sandbox']).default('production'),
      apiVersion: z.string().default('v62.0')
    });
    let v2 = z.object({
      environment: z.enum(['production', 'sandbox']),
      apiVersion: z.string().default('v62.0')
    });

    let cfg = SlateConfig.create(defineVersionedSchema(base).versions([v1, v2])).inheritFrom([
      {
        id: 'environment',
        sources: [
          {
            from: 'credentials',
            fields: { environment: 'environment' },
            requiredSourceFields: ['environment']
          }
        ]
      }
    ]);

    expect(cfg.discoveryConfigSchema).toBe(v2);
    expect(cfg.configSchema).toBe(v2);
    expect(cfg.inheritance).toHaveLength(1);
    expect(cfg.parseConfig({})).toEqual({ environment: 'production', apiVersion: 'v62.0' });
    expect(cfg.parseConfig({ environment: 'sandbox' })).toEqual({
      environment: 'sandbox',
      apiVersion: 'v62.0'
    });
  });

  it('supports versioned inputSchema, credentialsSchema, and inputInheritance on SlateAuth', () => {
    let base = z.object({
      environment: z.enum(['production', 'sandbox']).optional()
    });
    let v1 = z.object({});
    let v2 = z.object({ environment: z.enum(['production', 'sandbox']) });
    let creds = z.object({ environment: z.enum(['production', 'sandbox']) });

    let auth = SlateAuth.create()
      .output(z.object({ token: z.string() }))
      .addOauth({
        type: 'auth.oauth',
        key: 'oauth',
        name: 'OAuth',
        scopes: [],
        credentialsSchema: creds,
        inputSchema: defineVersionedSchema(base).versions([v1, v2]),
        inputInheritance: [
          {
            id: 'environment',
            sources: [
              {
                from: 'config',
                fields: { environment: 'environment' },
                requiredSourceFields: ['environment']
              }
            ]
          }
        ],
        getAuthorizationUrl: async ctx => {
          expectTypeOf(ctx.input).toEqualTypeOf<{
            environment?: 'production' | 'sandbox';
          }>();
          return { url: 'https://example.com' };
        },
        handleCallback: async () => ({ output: { token: 't' } })
      });

    let method = auth.authStack[0]!;
    expect(getDiscoveryInputSchema(method)).toBe(v2);
    expect(getDiscoveryCredentialsSchema(method)).toBe(creds);
    expect(parseInput(method, {})).toEqual({});
    expect(parseInput(method, { environment: 'sandbox' })).toEqual({
      environment: 'sandbox'
    });
  });
});
