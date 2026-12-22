import { describeMcpCompatibleToolSchemas } from '@slates/test';
import { expect, it } from 'vitest';
import { z } from 'zod';
import { provider } from './index';
import legacy from './legacy-schemas.json';
import { spec } from './spec';

const registeredTools = provider.actions.filter(action => action.type === 'tool');

describeMcpCompatibleToolSchemas('Lemlist tool inputs', provider.actions);
const record = (value: unknown) => z.record(z.string(), z.unknown()).parse(value);
const canonical = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(canonical)
    : value && typeof value === 'object'
      ? Object.fromEntries(
          Object.entries(value)
            .filter(([key]) => !['description', '$schema'].includes(key))
            .map(([key, item]) => [key, canonical(item)])
        )
      : value;
function compatible(oldValue: unknown, newValue: unknown, input: boolean) {
  const old = record(oldValue),
    current = record(newValue);
  for (const [key, value] of Object.entries(old)) {
    if (key === 'properties') {
      const fields = record(current.properties);
      for (const [field, schema] of Object.entries(record(value)))
        compatible(schema, fields[field], input);
    } else if (key === 'items') compatible(value, current.items, input);
    else if (['anyOf', 'oneOf', 'allOf'].includes(key)) {
      const branches = z.array(z.unknown()).parse(value),
        present = z.array(z.unknown()).parse(current[key]);
      expect(present).toHaveLength(branches.length);
      branches.forEach((branch, index) => compatible(branch, present[index], input));
    } else if (key === 'required') {
      const required = z.array(z.string()).parse(value),
        present =
          current.required === undefined ? [] : z.array(z.string()).parse(current.required);
      for (const field of required) expect(present).toContain(field);
      if (input) for (const field of present) expect(required).toContain(field);
    } else if (key === 'enum' && input)
      for (const item of z.array(z.unknown()).parse(value))
        expect(current.enum).toContainEqual(item);
    else expect(current[key]).toEqual(value);
  }
  if (input && old.required === undefined) expect(current.required ?? []).toEqual([]);
}
it.each(Object.entries(legacy))('preserves historical %s schemas', (key, schemas) => {
  const tool = provider.actions.find(action => action.key === key);
  expect(tool).toBeDefined();
  compatible(
    canonical(schemas.input),
    canonical(z.toJSONSchema(tool?.inputSchema as z.ZodType)),
    true
  );
  compatible(
    canonical(schemas.output),
    canonical(z.toJSONSchema(tool?.outputSchema as z.ZodType)),
    false
  );
});
it('retains stored auth, all 17 raw keys and short production IDs', () => {
  expect(registeredTools).toHaveLength(17);
  expect(new Set(registeredTools.map(tool => tool.key)).size).toBe(17);
  for (const tool of registeredTools) expect(`lemlist-${tool.key}`.length).toBeLessThan(60);
  expect(spec.authSchema.parse({ token: 'schema-only-key' })).toEqual({
    token: 'schema-only-key'
  });
  expect(spec.configSchema.parse({})).toEqual({});
});
it('keeps the legacy unsubscribe tool and its current replacement', () => {
  const old = provider.actions.find(tool => tool.key === 'manage_unsubscribes');
  expect(old?.tags?.deprecated).toBe(true);
  expect(old?.description).toContain('November 1, 2026');
  expect(provider.actions.find(tool => tool.key === 'manage_subscriptions')).toBeDefined();
});
