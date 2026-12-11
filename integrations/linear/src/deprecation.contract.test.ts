import { expect, test } from 'vitest';
import { provider } from './index';

test('marks manual cycle creation as deprecated and retains generated cycle tools', () => {
  const legacy = provider.actions.find(action => action.key === 'create_cycle');
  expect(legacy?.tags?.deprecated).toBe(true);
  expect(legacy?.description).toContain('DEPRECATED');
  expect(legacy?.instructions?.join(' ')).toContain('list_cycles');
  expect(provider.actions.map(action => action.key)).toEqual(
    expect.arrayContaining(['list_cycles', 'update_cycle'])
  );
});
