import { describe, expect, it, vi } from 'vitest';
import {
  lastCall,
  linearCalls,
  MAX_QUERY_COMPLEXITY,
  page,
  runTool,
  setLinear
} from './testing/linear-api';

vi.mock('slates', async original => {
  let { withFakeLinear } = await import('./testing/linear-api');
  return withFakeLinear(await original());
});

let tools = await import('./tools');

let times = { createdAt: '2026-12-25T00:00:00.000Z', updatedAt: '2026-12-25T00:00:00.000Z' };
let status = (id: string, name: string, type: string, position = 0, overrides = {}) => ({
  ...times,
  id,
  name,
  type,
  position,
  color: '#000',
  indefinite: false,
  archivedAt: null,
  ...overrides
});
let project = {
  ...times,
  id: 'project-1',
  name: 'Apollo',
  description: '',
  url: 'https://linear.app/p',
  state: 'started',
  progress: 0,
  teams: page([])
};
let defaults = [
  status('review', 'In Review', 'started', 2),
  status('old', 'Doing', 'started', 0, { archivedAt: times.createdAt }),
  status('progress', 'In Progress', 'started', 1),
  status('backlog', 'Backlog', 'backlog'),
  status('planned', 'Planned', 'planned'),
  status('completed', 'Completed', 'completed'),
  status('canceled', 'Canceled', 'canceled')
];

let write = async (
  kind: 'create' | 'update',
  input: Record<string, unknown>,
  projectStatuses = defaults
) => {
  setLinear({
    organization: { id: 'org-1', name: 'Acme', urlKey: 'acme', projectStatuses },
    projectCreate: { success: true, project },
    projectUpdate: { success: true, project }
  });
  if (kind === 'create') {
    await runTool(tools.createProjectTool, { name: 'Apollo', teamIds: ['team-1'], ...input });
    return lastCall('ProjectCreate')?.variables.input;
  }
  await runTool(tools.updateProjectTool, { projectId: 'project-1', ...input });
  return lastCall('ProjectUpdate')?.variables.input;
};

describe.each(['create', 'update'] as const)('the state given to %s_project', kind => {
  it.each([
    ['planned', 'planned'],
    ['started', 'progress'],
    ['completed', 'completed'],
    ['canceled', 'canceled'],
    ['backlog', 'backlog'],
    ['in review', 'review']
  ])('%s becomes the ID of a status', async (state, statusId) => {
    let input = await write(kind, { state });
    expect(input.statusId).toBe(statusId);
    expect(input).not.toHaveProperty('state');
    expect(linearCalls()).toHaveLength(2);
    expect(linearCalls()[0]?.complexity).toBeLessThan(MAX_QUERY_COMPLEXITY / 10);
  });

  it('paused becomes a paused status, by type or by name', async () => {
    let byType = [...defaults, status('paused', 'On Hold', 'paused')];
    expect((await write(kind, { state: 'paused' }, byType)).statusId).toBe('paused');

    let byName = [...defaults, status('named', 'Paused', 'planned', 5)];
    expect((await write(kind, { state: 'paused' }, byName)).statusId).toBe('named');
  });

  it('is refused before anything is written when no status fits', async () => {
    await expect(write(kind, { state: 'paused' })).rejects.toThrow(
      'This workspace has no project status for "paused". Use one of: Backlog, Planned, In Progress, In Review, Completed, Canceled.'
    );
    expect(linearCalls()).toHaveLength(1);
  });

  it('costs no request when it is not given', async () => {
    expect(await write(kind, { name: 'New' })).not.toHaveProperty('statusId');
    expect(linearCalls()).toHaveLength(1);
  });
});
