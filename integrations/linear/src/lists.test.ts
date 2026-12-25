import { beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  failNextCall,
  issueStore,
  lastCall,
  linearCalls,
  MAX_QUERY_COMPLEXITY,
  makeIssue,
  makeTeam,
  page,
  paged,
  runTool,
  setLinear,
  uuid
} from './testing/linear-api';

vi.mock('slates', async original => {
  let { withFakeLinear } = await import('./testing/linear-api');
  return withFakeLinear(await original());
});

let { provider } = await import('./index');
let tools = await import('./tools');

let allTools = provider.actions.filter((action: any) => action.type === 'tool') as any[];

let names = (count: number, prefix: string) =>
  Array.from({ length: count }, (_, i) => ({ id: `${prefix}-${i}`, name: `${prefix} ${i}` }));

let makeProject = (n: number, teamCount: number) => ({
  id: uuid(n),
  name: `Project ${n}`,
  description: '',
  url: 'https://linear.app/p',
  state: 'started',
  progress: 0.5,
  status: { name: 'In Progress' },
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
  lead: null,
  teams: paged(names(teamCount, 'team').map(team => ({ ...team, key: 'T' })))
});

beforeEach(() => setLinear({}));

describe('tool registration', () => {
  it('has unique keys and plain object schemas', () => {
    expect(new Set(allTools.map(tool => tool.key)).size).toBe(allTools.length);
    for (let tool of allTools) {
      for (let schema of [tool.inputSchema, tool.outputSchema]) {
        let json = z.toJSONSchema(schema) as any;
        expect(json.type, tool.key).toBe('object');
        expect(json.oneOf ?? json.anyOf ?? json.allOf, tool.key).toBeUndefined();
      }
    }
  });

  it('refers only to tools that exist', () => {
    let names = new Set(allTools.map(tool => tool.name));
    for (let { key, description, instructions = [] } of allTools) {
      for (let [, name] of [description, ...instructions]
        .join(' ')
        .matchAll(/"((?:[A-Z][a-z]+ )+[A-Z][a-z]+)"/g)) {
        expect(names.has(name!), `${key}: ${name}`).toBe(true);
      }
    }
  });

  it('says for every tool whether it reads, writes or destroys', () => {
    for (let { key, tags } of allTools) {
      let reads = /^(get|list|search)_/.test(key);
      expect(tags?.readOnly, key).toBe(reads);
      // Clients take a missing hint for "destructive".
      if (!reads) expect(tags?.destructive, key).toBe(key.startsWith('delete_'));
    }
  });
});

describe('page sizes', () => {
  it.each([
    ['list_issues', 'issues', {}],
    ['search_issues', 'searchIssues', { query: 'x' }],
    ['list_projects', 'projects', {}],
    ['list_cycles', 'cycles', {}],
    ['list_teams', 'teams', {}],
    ['list_labels', 'issueLabels', {}],
    ['list_documents', 'documents', {}],
    ['list_users', 'users', {}],
    ['list_workflow_states', 'workflowStates', {}]
  ])('%s stays below the limit with the largest page', async (key, field, input) => {
    setLinear({ [field]: page([]) });
    let tool = allTools.find(tool => tool.key === key);

    await runTool(tool, { ...input, first: 1000 });

    let [call] = linearCalls();
    expect(call?.variables.first).toBe(250);
    expect(call?.complexity).toBeLessThan(MAX_QUERY_COMPLEXITY);
  });

  it('keeps the default of 50', async () => {
    setLinear({ issues: page([]) });
    await runTool(tools.listIssuesTool, {});
    expect(lastCall('Issues')?.variables.first).toBe(50);
  });
});

describe('lists of one issue', () => {
  it.each([
    ['list_comments', 'comments']
  ])('%s stays below the limit with the largest page', async (key, field) => {
    setLinear({ issue: { [field]: page([]) } });
    let tool = allTools.find(tool => tool.key === key);

    await runTool(tool, { issueId: 'ENG-1', first: 1000 });

    expect(linearCalls()[0]?.variables.first).toBe(250);
    expect(linearCalls()[0]?.complexity).toBeLessThan(MAX_QUERY_COMPLEXITY);
  });
});

describe('lists inside a result', () => {
  it('reads all labels of an issue which has more than a row carries', async () => {
    let labels = names(14, 'label').map(label => ({ ...label, color: '#000' }));
    let crowded = makeIssue(1, { labelIds: labels.map(l => l.id), labels: paged(labels) });
    let plain = makeIssue(2);
    setLinear({ issues: issueStore([crowded, plain]) });

    let { issues } = await runTool(tools.listIssuesTool, {});

    expect(issues[0].labels).toHaveLength(14);
    expect(issues[1].labels).toHaveLength(1);
    expect(lastCall('IssueLabelsComplete')?.variables.ids).toEqual([uuid(1)]);
    expect(linearCalls().map(call => call.operation)).toEqual([
      'Issues',
      'IssueLabelsComplete'
    ]);
  });

  it('completes 250 crowded issues in affordable steps', async () => {
    let labels = names(11, 'label').map(label => ({ ...label, color: '#000' }));
    let all = Array.from({ length: 250 }, (_, i) =>
      makeIssue(i, { labelIds: labels.map(l => l.id), labels: paged(labels) })
    );
    setLinear({ issues: issueStore(all) });

    let { issues } = await runTool(tools.listIssuesTool, { first: 250 });

    expect(issues.every((issue: any) => issue.labels.length === 11)).toBe(true);
    for (let call of linearCalls()) {
      expect(call.complexity).toBeLessThan(MAX_QUERY_COMPLEXITY);
    }
  });

  it('reads all teams of a project which has more than a row carries', async () => {
    let projects = [makeProject(1, 12), makeProject(2, 2)];
    setLinear({
      projects: ({ filter }: any) =>
        page(projects.filter(project => !filter?.id || filter.id.in.includes(project.id)))
    });

    let output = await runTool(tools.listProjectsTool, {});

    expect(output.projects.map((project: any) => project.teams.length)).toEqual([12, 2]);
    expect(lastCall('ProjectTeamsComplete')?.variables.ids).toEqual([uuid(1)]);
    expect(lastCall('ProjectTeamsComplete')?.complexity).toBeLessThan(700);
  });

  it('get_issue says when a detailed answer leaves sub-issues out', async () => {
    let children = Array.from({ length: 251 }, (_, i) => makeIssue(i + 10));
    setLinear({ issue: makeIssue(1, { children: paged(children) }) });

    let issue = await runTool(tools.getIssueTool, { issueId: 'ENG-1', detailed: true });

    expect(issue.subIssues).toHaveLength(250);
    expect(issue.hasMoreSubIssues).toBe(true);
    expect(lastCall('Issue')?.complexity).toBeLessThan(MAX_QUERY_COMPLEXITY);
  });

  it('get_project says when it has more issues than returned', async () => {
    let issues = Array.from({ length: 300 }, (_, i) => makeIssue(i));
    let projectMilestones = page([
      { id: 'milestone-1', name: 'Beta', targetDate: '2027-01-31', sortOrder: 1 }
    ]);
    setLinear({
      project: { ...makeProject(1, 1), projectMilestones, issues: paged(issues) }
    });

    let short = await runTool(tools.getProjectTool, { projectId: uuid(1) });
    expect(short.issues).toHaveLength(50);
    expect(short.hasMoreIssues).toBe(true);
    expect(short).not.toHaveProperty('milestones');

    let project = await runTool(tools.getProjectTool, {
      projectId: uuid(1),
      includeMilestones: true
    });
    expect(project.milestones).toEqual([
      { milestoneId: 'milestone-1', name: 'Beta', targetDate: '2027-01-31', sortOrder: 1 }
    ]);
    expect(lastCall('Project')?.complexity).toBeLessThan(MAX_QUERY_COMPLEXITY);
  });

  it('get_team says when it has more labels than returned', async () => {
    setLinear({
      team: makeTeam(1, {
        states: paged([
          { id: 's', name: 'Todo', type: 'unstarted', color: '#1', position: 1 }
        ]),
        labels: paged(names(251, 'label').map(label => ({ ...label, color: '#000' }))),
        members: paged([])
      })
    });

    let team = await runTool(tools.getTeamTool, { teamId: 'team-1' });

    expect(team.labels).toHaveLength(50);
    expect(team).toMatchObject({
      hasMoreLabels: true,
      hasMoreWorkflowStates: false,
      hasMoreMembers: false
    });
    expect(lastCall('Team')?.complexity).toBeLessThan(MAX_QUERY_COMPLEXITY);
  });
});

describe('errors', () => {
  it("passes on Linear's message and code", async () => {
    setLinear({ issues: page([]) });
    failNextCall(429, {
      errors: [{ message: 'Rate limit exceeded', extensions: { code: 'RATELIMITED' } }]
    });

    await expect(runTool(tools.listIssuesTool, {})).rejects.toMatchObject({
      data: {
        message: expect.stringContaining('Rate limit exceeded'),
        upstreamCode: 'RATELIMITED'
      }
    });
  });

  let limited = { errors: [{ message: 'Rate limited', extensions: { code: 'RATELIMITED' } }] };
  let resets = {
    'x-ratelimit-requests-remaining': '4000',
    'x-ratelimit-requests-reset': '1798200000000',
    'x-ratelimit-complexity-remaining': '0',
    'x-ratelimit-complexity-reset': '1798196400000'
  };

  it.each([
    429, 400, 200
  ])('say when to go on after a rate limit with HTTP %s', async status => {
    setLinear({ issues: page([]) });
    failNextCall(status, limited, { 'retry-after': '42', ...resets });

    await expect(runTool(tools.listIssuesTool, {})).rejects.toMatchObject({
      data: {
        message: expect.stringContaining('Retry after 42 seconds.'),
        reason: 'linear_api_error',
        upstreamCode: 'RATELIMITED',
        retryable: true,
        retryAfter: '42',
        // Of the limit that is used up, not of the other one.
        rateLimitReset: '1798196400000'
      }
    });
  });

  it('give the reset time without a Retry-After header', async () => {
    setLinear({ issues: page([]) });
    failNextCall(429, limited, resets);

    let error = await runTool(tools.listIssuesTool, {}).catch(error => error);

    expect(error.data.message).toContain('Retry after 2026-12-25T11:00:00.000Z.');
    expect(error.data).not.toHaveProperty('retryAfter');
  });

  it('leave the limits out of other errors', async () => {
    setLinear({ issues: page([]) });
    failNextCall(400, { errors: [{ message: 'Bad filter' }] }, resets);

    let error = await runTool(tools.listIssuesTool, {}).catch(error => error);

    expect(error.data.message).toBe('Linear API request failed: HTTP 400: Bad filter');
    expect(error.data).not.toHaveProperty('rateLimitReset');
  });
});
