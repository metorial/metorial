import { describe, expect, it, vi } from 'vitest';
import {
  failNextCall,
  issueStore,
  lastCall,
  linearCalls,
  MAX_QUERY_COMPLEXITY,
  makeComment,
  makeIssue,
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

let tools = await import('./tools');

let state = (type: string) => ({ id: type, name: type, type, color: '#123456' });
let child = (n: number, parent: number, type: string) =>
  makeIssue(n, {
    parent: { id: uuid(parent), identifier: `ENG-${parent}` },
    state: state(type)
  });
let commentOn = (n: number, issue: number) => ({ ...makeComment(n), issueId: uuid(issue) });

describe('issue rows', () => {
  it('carry everything a list or board shows', async () => {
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

    let { issues } = await runTool(tools.listIssuesTool, { includeArchived: true });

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

    let { issues } = await runTool(tools.listIssuesTool, { first: 2 });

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

  it('say null instead of a wrong number when there is too much to count', async () => {
    let comments = Array.from({ length: 2501 }, (_, i) => commentOn(i, 1));
    setLinear({ issues: issueStore([makeIssue(1)]), comments: paged(comments) });

    let { issues } = await runTool(tools.listIssuesTool, { first: 1 });

    expect(issues[0]).toMatchObject({ commentCount: null, subIssueCount: 0 });
  });

  it('come back from get_issue with counts and state of the sub-issues', async () => {
    setLinear({
      issue: makeIssue(1, {
        children: page([child(2, 1, 'completed'), child(3, 1, 'started')]),
        comments: page([makeComment(1), makeComment(2, { issue: null })])
      })
    });

    let issue = await runTool(tools.getIssueTool, { issueId: 'ENG-1' });

    expect(issue).toMatchObject({
      subIssueCount: 2,
      subIssueDoneCount: 1,
      commentCount: 1,
      assigneeEmail: 'ada@example.com',
      subIssues: [{ stateType: 'completed', stateColor: '#123456' }, { stateType: 'started' }]
    });
  });
});

describe('writes', () => {
  it('return the same row', async () => {
    setLinear({
      issueUpdate: { success: true, issue: makeIssue(1) },
      issues: issueStore([child(2, 1, 'completed')]),
      comments: paged([commentOn(1, 1)])
    });

    let issue = await runTool(tools.updateIssueTool, { issueId: 'ENG-1', title: 'New' });

    expect(issue).toMatchObject({ number: 1, subIssueCount: 1, commentCount: 1 });
  });

  it('are not reported as failed when only the counting fails', async () => {
    setLinear({
      // The write itself passes, the next request doesn't.
      issueCreate: () => {
        failNextCall(500, { errors: [{ message: 'Down' }] });
        return { success: true, issue: makeIssue(1) };
      }
    });

    let issue = await runTool(tools.createIssueTool, { teamId: 'team-1', title: 'New' });

    expect(issue).toMatchObject({
      identifier: 'ENG-1',
      subIssueCount: null,
      commentCount: null
    });
  });
});
