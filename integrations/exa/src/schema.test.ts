import { ServiceError } from '@lowerdeck/error';
import { describeMcpCompatibleToolSchemas } from '@slates/test';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { provider } from './index';
import legacy from './legacy-schema.json';

describeMcpCompatibleToolSchemas('Exa tool schemas', provider.actions);
function retained(before: Record<string, any>, after: Record<string, any>) {
  for (const name of ['type', 'const'])
    if (before[name] !== undefined) expect(after[name]).toEqual(before[name]);
  if (before.enum) for (const value of before.enum) expect(after.enum).toContain(value);
  if (before.properties)
    for (const [key, value] of Object.entries(before.properties)) {
      expect(after.properties).toHaveProperty(key);
      retained(value as Record<string, any>, after.properties[key]);
    }
  if (before.items) retained(before.items, after.items);
  for (const name of ['anyOf', 'oneOf'])
    if (before[name])
      for (const value of before[name])
        expect(after[name]).toEqual(expect.arrayContaining([expect.objectContaining(value)]));
}
describe('Historical contracts', () => {
  for (const [key, shape] of Object.entries(legacy))
    it(`${key} retains original keys, fields and types`, () => {
      const action = provider.actions.find(a => a.key === key)!;
      expect(action).toBeDefined();
      retained(shape.input, z.toJSONSchema(action.inputSchema, { io: 'input' }));
      retained(shape.output, z.toJSONSchema(action.outputSchema));
    });
  it('registers only the approved 23 tools with bounded production IDs', () => {
    expect(provider.actions).toHaveLength(23);
    expect(provider.actions.every(a => a.type === 'tool' && `exa-${a.key}`.length < 60)).toBe(
      true
    );
    expect(provider.actions.map(a => a.key)).toContain('get_team_info');
  });
});

describe('Research API retirement', () => {
  const tools = provider.actions.filter(action => action.type === 'tool');
  const retiredKeys = ['create_research', 'get_research_status'];

  it.each(retiredKeys)('keeps %s registered and returns a gone error', async key => {
    const tool = tools.find(action => action.key === key)!;
    expect(tool.tags?.deprecated).toBe(true);
    expect(tool.description).toMatch(/^DEPRECATED — Exa retired Research/);
    expect(tool.instructions).toEqual([expect.stringContaining('Exa Agent')]);

    // The retired endpoint cannot prove useful live behavior. The local
    // handler must fail before reading credentials or dispatching a request.
    const context = new Proxy(
      {},
      {
        get: () => {
          throw new Error('Retired Research tool read invocation context.');
        }
      }
    );
    const result = tool.handleInvocation(context as never);
    await expect(result).rejects.toBeInstanceOf(ServiceError);
    await expect(result).rejects.toMatchObject({
      data: {
        status: 410,
        message: expect.stringContaining('Exa retired its Research API.')
      }
    });
  });
});
