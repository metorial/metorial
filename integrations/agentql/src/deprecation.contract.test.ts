import assert from 'node:assert/strict';
import { test } from 'node:test';
import { provider } from './index';

test('retains the deprecated session listing and the aggregate usage tool', () => {
  const legacy = provider.actions.find(action => action.key === 'list_session_usage');
  assert.equal(legacy?.tags?.deprecated, true);
  assert.match(legacy?.description ?? '', /DEPRECATED.*get_usage/);
  assert.ok(provider.actions.some(action => action.key === 'get_usage'));
});
