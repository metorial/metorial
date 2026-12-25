import { describe, expect, it, vi } from 'vitest';
import { estimateScale } from './lib/estimates';
import {
  failNextCall,
  lastCall,
  linearCalls,
  MAX_QUERY_COMPLEXITY,
  makeIssue,
  makeTeam,
  page,
  paged,
  runTool,
  setLinear
} from './testing/linear-api';

vi.mock('slates', async original => {
  let { withFakeLinear } = await import('./testing/linear-api');
  return withFakeLinear(await original());
});

let { getWorkspaceBootstrapTool: tool } = await import('./tools');

let person = (n: number) => ({
  ...makeIssue(1).assignee,
  id: `user-${n}`,
  active: true,
  admin: false,
  guest: false,
  app: n === 2,
  url: 'https://linear.app/u',
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z'
});

let workspace = (overrides: Record<string, unknown> = {}) => ({
  viewer: {
    ...person(1),
    teams: page([
      makeTeam(1, {
        issueEstimationType: 'tShirt',
        defaultIssueState: { id: 'state-1' },
        activeCycle: { id: 'cycle-1' }
      }),
      makeTeam(2, { parent: { id: 'team-1' }, cyclesEnabled: false })
    ])
  },
  organization: { id: 'org-1', name: 'Acme', urlKey: 'acme', logoUrl: null },
  workflowStates: page([
    {
      id: 'state-1',
      name: 'Todo',
      type: 'unstarted',
      color: '#111',
      position: 1,
      team: makeTeam(1)
    }
  ]),
  issueLabels: page([
    { id: 'label-1', name: 'Bug', color: '#f00', isGroup: false, team: null, parent: null }
  ]),
  users: page([person(1), person(2)]),
  projects: page([
    {
      id: 'project-1',
      name: 'Apollo',
      color: '#0f0',
      url: 'https://linear.app/acme/project/a',
      progress: 0.25,
      status: { id: 'status-1', name: 'Under way', type: 'started', color: '#0f0' },
      lead: { id: 'user-1' },
      teams: page([makeTeam(1)])
    }
  ]),
  cycles: page([
    {
      id: 'cycle-1',
      number: 4,
      startsAt: '2026-12-21T00:00:00.000Z',
      endsAt: '2027-01-04T00:00:00.000Z',
      progress: 0.5,
      isActive: true,
      isNext: false,
      team: makeTeam(1)
    }
  ]),
  ...overrides
});

describe('get_workspace_bootstrap', () => {
  it('returns the workspace in one call', async () => {
    setLinear(workspace(), { date: 'Fri, 25 Dec 2026 10:00:07 GMT' });

    let output = await runTool(tool, {});

    expect(output).toMatchObject({
      viewer: { userId: 'user-1', displayName: 'ada' },
      organization: { organizationId: 'org-1', urlKey: 'acme' },
      teams: [
        {
          teamId: 'team-1',
          defaultStateId: 'state-1',
          activeCycleId: 'cycle-1',
          estimationType: 'tShirt',
          estimateScale: [
            { value: 1, label: 'XS' },
            { value: 2, label: 'S' },
            { value: 3, label: 'M' },
            { value: 5, label: 'L' },
            { value: 8, label: 'XL' }
          ]
        },
        { teamId: 'team-2', parentTeamId: 'team-1', activeCycleId: null }
      ],
      workflowStates: [{ stateId: 'state-1', teamId: 'team-1', type: 'unstarted' }],
      labels: [{ labelId: 'label-1', teamId: null }],
      users: [
        { userId: 'user-1', isApp: false },
        { userId: 'user-2', isApp: true, avatarUrl: 'https://example.com/ada.png' }
      ],
      projects: [{ projectId: 'project-1', statusType: 'started', teamIds: ['team-1'] }],
      cycles: [{ cycleId: 'cycle-1', teamId: 'team-1', isActive: true }],
      truncated: []
    });
    expect(output.serverTime.startsWith('2026-12-25T10:00:0')).toBe(true);
  });

  it('uses six affordable queries, limited to my teams', async () => {
    setLinear(workspace());

    await runTool(tool, {});

    expect(linearCalls()).toHaveLength(6);
    for (let call of linearCalls()) {
      expect(call.complexity, call.operation).toBeLessThan(MAX_QUERY_COMPLEXITY);
    }
    expect(lastCall('BootstrapLabels')?.variables.filter).toEqual({
      or: [{ team: { null: true } }, { team: { id: { in: ['team-1', 'team-2'] } } }]
    });
    expect(lastCall('BootstrapProjects')?.variables.filter).toEqual({
      status: { type: { nin: ['completed', 'canceled'] } },
      accessibleTeams: { some: { id: { in: ['team-1', 'team-2'] } } }
    });
  });

  it('reads long lists page by page and names the ones it gave up on', async () => {
    let label = (n: number) => ({
      id: `l-${n}`,
      name: `L${n}`,
      color: '#000',
      isGroup: false
    });
    let users = Array.from({ length: 5001 }, (_, i) => person(i));
    setLinear(
      workspace({
        issueLabels: paged(Array.from({ length: 251 }, (_, i) => label(i))),
        users: paged(users)
      })
    );

    let output = await runTool(tool, {});

    expect(output.labels).toHaveLength(251);
    expect(output.users).toHaveLength(5000);
    expect(output.truncated).toEqual(['users']);
  });

  it('works for somebody without teams', async () => {
    setLinear(workspace({ viewer: { ...person(1), teams: page([]) } }));

    let output = await runTool(tool, {});

    expect(output).toMatchObject({ teams: [], workflowStates: [], projects: [], cycles: [] });
    expect(lastCall('BootstrapLabels')?.variables.filter).toEqual({ team: { null: true } });
  });

  it('fails as a whole when one query fails', async () => {
    setLinear(workspace());
    failNextCall(401, { errors: [{ message: 'Not authenticated' }] });
    await expect(runTool(tool, {})).rejects.toThrow('Not authenticated');
  });
});

describe('estimateScale', () => {
  it('follows the settings of the team', () => {
    let values = (settings: object) => estimateScale(settings).map(({ value }) => value);

    expect(values({ issueEstimationType: 'notUsed' })).toEqual([]);
    expect(values({ issueEstimationType: 'fibonacci' })).toEqual([1, 2, 3, 5, 8]);
    expect(
      values({ issueEstimationType: 'exponential', issueEstimationExtended: true })
    ).toEqual([1, 2, 4, 8, 16, 32, 64]);
    expect(values({ issueEstimationType: 'linear', issueEstimationAllowZero: true })).toEqual([
      0, 1, 2, 3, 4, 5
    ]);
  });
});
