import { describe, expect, it } from 'vitest';
import { slatesAuthenticationMethod } from './authMethod';

let authMethod = {
  id: 'oauth',
  name: 'OAuth',
  type: 'auth.oauth',
  inputSchema: {},
  outputSchema: {},
  docs: []
};

describe('slatesAuthenticationMethod', () => {
  it('parses the adminSetup capability with and without the required flag', () => {
    for (let adminSetup of [
      { enabled: true },
      { enabled: true, required: false },
      { enabled: true, required: true }
    ]) {
      let parsed = slatesAuthenticationMethod.parse({
        ...authMethod,
        capabilities: { adminSetup }
      });
      expect(parsed.capabilities.adminSetup).toEqual(adminSetup);
    }
  });

  it('rejects a non-boolean required flag', () => {
    expect(
      slatesAuthenticationMethod.safeParse({
        ...authMethod,
        capabilities: { adminSetup: { enabled: true, required: 'yes' } }
      }).success
    ).toBe(false);
  });

  it('parses optional credentialsSchema and inputInheritance', () => {
    let parsed = slatesAuthenticationMethod.parse({
      ...authMethod,
      capabilities: {},
      credentialsSchema: {
        type: 'object',
        properties: { environment: { type: 'string' } }
      },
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
      ]
    });

    expect(parsed.credentialsSchema).toEqual({
      type: 'object',
      properties: { environment: { type: 'string' } }
    });
    expect(parsed.inputInheritance).toHaveLength(1);
    expect(parsed.inputInheritance?.[0]?.id).toBe('environment');
  });

  it('rejects invalid inputInheritance source origin', () => {
    expect(
      slatesAuthenticationMethod.safeParse({
        ...authMethod,
        capabilities: {},
        inputInheritance: [
          {
            id: 'env',
            sources: [
              {
                from: 'invalid',
                fields: { environment: 'environment' },
                requiredSourceFields: ['environment']
              }
            ]
          }
        ]
      }).success
    ).toBe(false);
  });
});
