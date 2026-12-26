import { describe, expect, it, vi } from 'vitest';
import {
  failNextCall,
  issueStore,
  lastCall,
  linearCalls,
  MAX_QUERY_COMPLEXITY,
  makeComment,
  makeIssue,
  paged,
  runTool,
  setLinear,
  uuid
} from './testing/linear-api';

vi.mock('slates', async original => {
  let { withFakeLinear } = await import('./testing/linear-api');
  return withFakeLinear(await original());
});

let tools = await import('./tools');

let state = (type: string) => ({ id: type, name: type, type, color: '#123456' });
let child = (n: number, parent: number, type: string) =>
  makeIssue(n, {
    parent: { id: uuid(parent), identifier: `ENG-${parent}` },
    state: state(type)
  });
let commentOn = (n: number, issue: number) => ({ ...makeComment(n), issueId: uuid(issue) });

describe('issue rows', () => {
  it('carry everything a list or board shows when detailed', async () => {
    let issue = makeIssue(7, {
      delegate: {
        id: 'agent-1',
        name: 'Robo',
        displayName: 'robo',
        avatarUrl: 'https://example.com/robo.png'
      },
      projectMilestone: { id: 'milestone-1', name: 'Beta' },
      cycle: { id: 'cycle-1', name: null, number: 12 },
      parent: { id: uuid(1), identifier: 'ENG-1' },
      state: state('canceled'),
      canceledAt: '2026-12-05T00:00:00.000Z',
      archivedAt: '2026-12-06T00:00:00.000Z',
      trashed: true
    });
    setLinear({ issues: issueStore([issue]) });

    let { issues } = await runTool(tools.listIssuesTool, {
      includeArchived: true,
      detailed: true,
      includeCounts: true
    });

    expect(issues).toEqual([
      {
        issueId: uuid(7),
        identifier: 'ENG-7',
        number: 7,
        title: 'Issue 7',
        description: 'About 7',
        priority: 2,
        priorityLabel: 'High',
        estimate: 3,
        dueDate: '2026-12-31',
        url: 'https://linear.app/acme/issue/ENG-7',
        teamId: 'team-1',
        teamName: 'Engineering',
        stateId: 'canceled',
        stateName: 'canceled',
        stateType: 'canceled',
        stateColor: '#123456',
        assigneeId: 'user-1',
        assigneeName: 'ada',
        assigneeAvatarUrl: 'https://example.com/ada.png',
        creatorId: 'user-2',
        creatorName: 'Alan Turing',
        delegateId: 'agent-1',
        delegateName: 'robo',
        delegateAvatarUrl: 'https://example.com/robo.png',
        projectId: 'project-1',
        projectName: 'Apollo',
        milestoneId: 'milestone-1',
        milestoneName: 'Beta',
        cycleId: 'cycle-1',
        cycleName: null,
        cycleNumber: 12,
        parentId: uuid(1),
        parentIdentifier: 'ENG-1',
        labels: [{ labelId: 'label-1', name: 'Bug', color: '#f00' }],
        subIssueCount: 0,
        subIssueDoneCount: 0,
        commentCount: 0,
        sortOrder: -12.5,
        createdAt: '2026-12-01T00:00:00.000Z',
        updatedAt: '2026-12-02T00:00:00.000Z',
        startedAt: '2026-12-01T12:00:00.000Z',
        completedAt: null,
        canceledAt: '2026-12-05T00:00:00.000Z',
        archivedAt: '2026-12-06T00:00:00.000Z',
        trashed: true
      }
    ]);
  });

  it('leave out the description only when told to', async () => {
    setLinear({ issues: issueStore([makeIssue(1, { description: null })]) });

    let { issues } = await runTool(tools.listIssuesTool, {});
    expect(issues[0].description).toBeNull();

    let without = await runTool(tools.listIssuesTool, { includeDescription: false });
    expect(without.issues[0]).not.toHaveProperty('description');
    expect(lastCall('Issues')?.query).not.toMatch(/description/);
  });

  it('count sub-issues and comments over several pages', async () => {
    let all = [
      makeIssue(1),
      makeIssue(2),
      ...Array.from({ length: 260 }, (_, i) =>
        child(100 + i, 1, ['completed', 'canceled', 'duplicate', 'started'][i % 4]!)
      ),
      child(900, 2, 'completed')
    ];
    let comments = Array.from({ length: 600 }, (_, i) => commentOn(i, i < 599 ? 2 : 1));
    setLinear({ issues: issueStore(all), comments: paged(comments) });

    let { issues } = await runTool(tools.listIssuesTool, { first: 2, includeCounts: true });

    expect(issues).toMatchObject([
      { subIssueCount: 260, subIssueDoneCount: 195, commentCount: 1 },
      { subIssueCount: 1, subIssueDoneCount: 1, commentCount: 599 }
    ]);
    let counting = linearCalls().filter(call => call.operation === 'IssueCounts');
    // The sub-issues are through after the second page.
    expect(counting.map(call => call.variables.withChildren)).toEqual([true, true, false]);
    for (let call of counting) {
      expect(call.complexity).toBeLessThan(MAX_QUERY_COMPLEXITY / 5);
    }
  });

  it('have no count instead of a wrong one when there is too much to count', async () => {
    let comments = Array.from({ length: 1001 }, (_, i) => commentOn(i, 1));
    setLinear({ issues: issueStore([makeIssue(1)]), comments: paged(comments) });

    let { issues } = await runTool(tools.listIssuesTool, { first: 1, includeCounts: true });

    expect(issues[0]).toMatchObject({ subIssueCount: 0, subIssueDoneCount: 0 });
    expect(issues[0]).not.toHaveProperty('commentCount');
    expect(linearCalls()).toHaveLength(5);
  });

  it.each([
    ['list_issues', tools.listIssuesTool, {}],
    ['list_issue_changes', tools.listIssueChangesTool, { updatedAfter: '2026-12-01' }]
  ])('of %s are counted only on request, and come without counts when that fails', async (_key, tool, input) => {
    let issues = issueStore([makeIssue(1)]);
    setLinear({ issues });
    let plain = await runTool(tool, input);
    expect(linearCalls()).toHaveLength(1);
    expect(plain.issues[0]).not.toHaveProperty('commentCount');

    setLinear({
      issues: (args: any) => {
        failNextCall(500, { errors: [{ message: 'Down' }] });
        return issues(args);
      }
    });
    let failed = await runTool(tool, { ...input, includeCounts: true });
    expect(linearCalls()).toHaveLength(2);
    expect(failed.issues).toEqual(plain.issues);
  });

  it('keep the counts that were complete when a later request fails', async () => {
    let comments = paged(Array.from({ length: 300 }, (_, i) => commentOn(i, 1)));
    setLinear({
      issues: issueStore([makeIssue(1), child(2, 1, 'started')]),
      comments: (args: any) => {
        failNextCall(500, { errors: [{ message: 'Down' }] });
        return comments(args);
      }
    });

    let { issues } = await runTool(tools.listIssuesTool, { includeCounts: true });

    expect(issues[0].subIssueCount).toBe(1);
    expect(issues[0]).not.toHaveProperty('commentCount');
  });

  it('come from the change feed with details unless told otherwise', async () => {
    setLinear({ issues: issueStore([makeIssue(1)]) });
    let input = { updatedAfter: '2026-12-01' };

    let { issues } = await runTool(tools.listIssueChangesTool, input);
    expect(issues[0]).toMatchObject({ number: 1, stateType: 'started', trashed: false });

    let short = await runTool(tools.listIssueChangesTool, { ...input, detailed: false });
    expect(Object.keys(short.issues[0]).sort()).toEqual(
      basicKeys.filter(key => key !== 'description')
    );
  });
});

// What these tools returned before they learned more. Callers who don't ask pay for no more.
let basicKeys = [
  'assigneeId',
  'assigneeName',
  'createdAt',
  'description',
  'dueDate',
  'estimate',
  'identifier',
  'issueId',
  'labels',
  'priority',
  'priorityLabel',
  'projectId',
  'projectName',
  'stateId',
  'stateName',
  'teamId',
  'teamName',
  'title',
  'updatedAt',
  'url'
];

describe('answers to callers who ask for nothing more', () => {
  let issue = makeIssue(1);
  it.each([
    ['list_issues', tools.listIssuesTool, {}, 'Issues'],
    ['search_issues', tools.searchIssuesTool, { query: 'x' }, 'IssueSearch'],
    ['create_issue', tools.createIssueTool, { teamId: 'team-1', title: 'x' }, 'IssueCreate'],
    ['update_issue', tools.updateIssueTool, { issueId: 'ENG-1', title: 'x' }, 'IssueUpdate'],
    [
      'update_issues',
      tools.updateIssuesTool,
      { issueIds: [uuid(1)], priority: 1 },
      'IssueBatchUpdate'
    ]
  ])('%s: one request and the basic fields', async (key, tool, input, operation) => {
    setLinear({
      issues: issueStore([issue]),
      searchIssues: paged([issue]),
      issueCreate: { success: true, issue },
      issueUpdate: { success: true, issue },
      issueBatchUpdate: { success: true, issues: [issue] }
    });
    let read = async (more = {}) => {
      let output = await runTool(tool, { ...input, ...more });
      return output.issues?.[0] ?? output;
    };

    expect(Object.keys(await read()).sort()).toEqual(
      // The answer to a batch can be 50 rows long.
      basicKeys.filter(name => key !== 'update_issues' || name !== 'description')
    );
    expect(linearCalls().map(call => call.operation)).toEqual([operation]);
    expect(await read({ detailed: true })).toMatchObject({ number: 1, stateType: 'started' });
  });

  it('get_issue: 50 comments and sub-issues in the short form', async () => {
    let children = Array.from({ length: 60 }, (_, i) => child(i + 10, 1, 'completed'));
    let comments = Array.from({ length: 60 }, (_, i) => makeComment(i));
    setLinear({
      issue: makeIssue(1, { children: paged(children), comments: paged(comments) })
    });

    let output = await runTool(tools.getIssueTool, { issueId: 'ENG-1' });

    expect(output.subIssues).toHaveLength(50);
    expect(output.subIssues[0]).toEqual({
      issueId: uuid(10),
      identifier: 'ENG-10',
      title: 'Issue 10',
      priority: 2,
      stateName: 'completed',
      assigneeName: 'Ada Lovelace'
    });
    expect(output.comments).toHaveLength(50);
    expect(output.comments[0]).toEqual({
      commentId: uuid(0),
      body: 'Comment 0',
      authorName: 'ada',
      authorEmail: 'ada@example.com',
      createdAt: '2026-12-03T00:00:00.000Z'
    });
    expect(output).toMatchObject({ hasMoreSubIssues: true, hasMoreComments: true });
    expect(output).not.toHaveProperty('sortOrder');

    let detailed = await runTool(tools.getIssueTool, { issueId: 'ENG-1', detailed: true });
    expect(detailed.subIssues).toHaveLength(60);
    expect(detailed.subIssues[0]).toMatchObject({
      stateType: 'completed',
      assigneeId: 'user-1'
    });
    expect(detailed).toMatchObject({ sortOrder: -12.5, hasMoreSubIssues: false });
  });
});
