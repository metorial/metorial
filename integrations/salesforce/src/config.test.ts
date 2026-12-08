import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { config, normalizeSalesforceConfig, normalizeSalesforceCustomDomain } from './config';

describe('Salesforce config normalization', () => {
  it('defaults to production and preserves apiVersion', () => {
    expect(normalizeSalesforceConfig({ apiVersion: 'v61.0' })).toEqual({
      apiVersion: 'v61.0',
      environment: 'production'
    });
  });

  it('clears customDomain outside custom environments', () => {
    expect(
      normalizeSalesforceConfig({
        apiVersion: 'v62.0',
        environment: 'sandbox',
        customDomain: 'acme.my'
      })
    ).toEqual({
      apiVersion: 'v62.0',
      environment: 'sandbox'
    });
  });

  it('requires customDomain for custom environments', () => {
    expect(() =>
      normalizeSalesforceConfig({
        apiVersion: 'v62.0',
        environment: 'custom'
      })
    ).toThrow('Salesforce customDomain is required');
  });

  it('rejects custom config without customDomain at schema validation time', () => {
    expect(
      config.configSchema.safeParse({
        environment: 'custom',
        apiVersion: 'v62.0'
      }).success
    ).toBe(false);
    expect(
      config.safeParseConfig({
        environment: 'custom',
        apiVersion: 'v62.0'
      }).success
    ).toBe(false);
  });

  it('accepts legacy v1 configs and v2 configs through parseConfig', () => {
    expect(config.parseConfig({})).toEqual({
      environment: 'production',
      apiVersion: 'v62.0'
    });
    expect(config.parseConfig({ apiVersion: 'v61.0' })).toEqual({
      environment: 'production',
      apiVersion: 'v61.0'
    });
    expect(config.parseConfig({ environment: 'sandbox' })).toEqual({
      environment: 'sandbox',
      apiVersion: 'v62.0'
    });
    expect(config.parseConfig({ environment: 'custom', customDomain: 'acme.my' })).toEqual({
      environment: 'custom',
      customDomain: 'acme.my',
      apiVersion: 'v62.0'
    });
  });

  it('exposes v2 discovery schema and credentials inheritance rules', () => {
    let schema = z.toJSONSchema(config.discoveryConfigSchema) as Record<string, any>;

    expect(schema.type).toBe('object');
    expect(schema.required).toContain('environment');
    expect(schema.properties?.environment).not.toHaveProperty('default');
    expect(schema.properties?.apiVersion?.default).toBe('v62.0');

    expect(config.inheritance).toEqual([
      {
        id: 'environment',
        sources: [
          {
            from: 'credentials',
            fields: {
              environment: 'environment',
              customDomain: 'customDomain'
            },
            requiredSourceFields: ['environment']
          }
        ]
      }
    ]);
  });

  it('normalizes customDomain input forms', () => {
    expect(normalizeSalesforceCustomDomain('acme')).toBe('acme.my.salesforce.com');
    expect(normalizeSalesforceCustomDomain('acme.my')).toBe('acme.my.salesforce.com');
    expect(normalizeSalesforceCustomDomain('Acme.My.Salesforce.Com')).toBe(
      'acme.my.salesforce.com'
    );
    expect(normalizeSalesforceCustomDomain('https://acme.my.salesforce.com/setup')).toBe(
      'acme.my.salesforce.com'
    );
  });
});
