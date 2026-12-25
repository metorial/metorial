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
  status: status('progress', 'In Progress', 'started', 1),
  issues: page([]),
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
  projectStatuses = defaults,
  current = status('triage', 'Triage', 'backlog', 9)
) => {
  setLinear({
    organization: { id: 'org-1', name: 'Acme', urlKey: 'acme', projectStatuses },
    project: { ...project, status: current },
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
    ['in review', 'review'],
    ['Backlog', 'backlog'],
    // No status has this name.
    ['Started', 'progress']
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

describe('the current status of a project', () => {
  let shipped = status('shipped', 'Shipped', 'completed', -1);
  let statuses = [...defaults, shipped];
  let review = defaults[0]!;

  it('stays when it has the type already, without a write when nothing else changes', async () => {
    expect(await write('update', { state: 'started' }, statuses, review)).toBeUndefined();
    expect(await write('update', { state: 'started', name: 'New' }, statuses, review)).toEqual(
      {
        name: 'New'
      }
    );
    // Also when the workspace no longer offers it.
    let old = status('gone', 'Doing', 'started', 0, { archivedAt: times.createdAt });
    expect(await write('update', { state: 'started' }, statuses, old)).toBeUndefined();
  });

  it('gives way to another type and to a name, which is exact', async () => {
    expect(await write('update', { state: 'completed' }, statuses, review)).toEqual({
      statusId: 'shipped'
    });
    expect(await write('update', { state: 'In Progress' }, statuses, review)).toEqual({
      statusId: 'progress'
    });
    expect(await write('update', { state: 'Completed' }, statuses, shipped)).toEqual({
      statusId: 'completed'
    });
  });

  it('is named in the answer only to those who set a state', async () => {
    setLinear({
      organization: { projectStatuses: defaults },
      project: { ...project, status: review },
      projectCreate: { success: true, project },
      projectUpdate: { success: true, project }
    });
    let update = (input: object) =>
      runTool(tools.updateProjectTool, { projectId: 'project-1', ...input });
    let create = (input: object) =>
      runTool(tools.createProjectTool, { name: 'Apollo', teamIds: ['team-1'], ...input });

    expect(await update({ state: 'started' })).toMatchObject({
      state: 'started',
      statusName: 'In Review'
    });
    expect(await create({ state: 'started' })).toMatchObject({ statusName: 'In Progress' });
    expect(await update({ name: 'New' })).not.toHaveProperty('statusName');
    expect(await create({})).not.toHaveProperty('statusName');
  });
});
