import { describe, expect, it, vi } from 'vitest';
import {
  estimateComplexity,
  issueStore,
  lastCall,
  linearCalls,
  MAX_QUERY_COMPLEXITY,
  makeIssue,
  page,
  runTool,
  setLinear,
  uuid
} from './testing/linear-api';

vi.mock('slates', async original => {
  let { withFakeLinear } = await import('./testing/linear-api');
  return withFakeLinear(await original());
});

let tools = await import('./tools');

describe('list_issues filters', () => {
  let filterFor = async (input: Record<string, unknown>) => {
    setLinear({ issues: page([]) });
    await runTool(tools.listIssuesTool, input);
    return lastCall('Issues')?.variables.filter;
  };

  it('keeps the filters for a single value', async () => {
    expect(await filterFor({})).toBeUndefined();
    expect(await filterFor({ teamId: 'team-1', stateId: 'state-1' })).toEqual({
      team: { id: { eq: 'team-1' } },
      state: { id: { eq: 'state-1' } }
    });
  });

  it('accepts several values per field', async () => {
    expect(
      await filterFor({
        teamId: 'team-1',
        teamIds: ['team-1', 'team-2'],
        assigneeIds: ['user-1'],
        projectIds: ['project-1', 'project-2'],
        cycleIds: ['cycle-1'],
        stateIds: ['state-1'],
        stateTypes: ['started', 'unstarted'],
        labelIds: ['label-1', 'label-2'],
        priorities: [1, 2],
        dueAfter: '2026-12-01',
        dueBefore: '2026-12-31'
      })
    ).toEqual({
      team: { id: { eq: 'team-1' } },
      and: [
        { team: { id: { in: ['team-1', 'team-2'] } } },
        { project: { id: { in: ['project-1', 'project-2'] } } },
        { cycle: { id: { in: ['cycle-1'] } } },
        { state: { id: { in: ['state-1'] } } },
        { assignee: { id: { in: ['user-1'] } } },
        { state: { type: { in: ['started', 'unstarted'] } } },
        { labels: { some: { id: { in: ['label-1', 'label-2'] } } } },
        { priority: { in: [1, 2] } },
        { dueDate: { gte: '2026-12-01' } },
        { dueDate: { lte: '2026-12-31' } }
      ]
    });
  });

  it('finds unassigned issues, alone or beside some people', async () => {
    expect(await filterFor({ unassigned: true })).toEqual({
      and: [{ assignee: { null: true } }]
    });
    expect(await filterFor({ unassigned: true, assigneeIds: ['user-1'] })).toEqual({
      and: [{ or: [{ assignee: { null: true } }, { assignee: { id: { in: ['user-1'] } } }] }]
    });
  });

  it('searches text and ignores empty conditions', async () => {
    expect(await filterFor({ text: ' login ', teamIds: [], unassigned: false })).toEqual({
      and: [
        {
          or: [
            { title: { containsIgnoreCase: 'login' } },
            { description: { containsIgnoreCase: 'login' } }
          ]
        }
      ]
    });
    expect(await filterFor({ text: '  ', labelIds: [] })).toBeUndefined();
  });

  it('orders by last update on request', async () => {
    await filterFor({ orderBy: 'updatedAt' });
    expect(lastCall('Issues')?.variables.orderBy).toBe('updatedAt');
  });
});

describe('update_issue', () => {
  let updateWith = async (input: Record<string, unknown>) => {
    setLinear({
      issueUpdate: { success: true, issue: makeIssue(1) },
      issues: issueStore([])
    });
    await runTool(tools.updateIssueTool, { issueId: 'ENG-1', ...input });
    return lastCall('IssueUpdate')?.variables.input;
  };

  it('sends only what was given, under the names Linear uses', async () => {
    expect(await updateWith({ title: 'New' })).toEqual({ title: 'New' });
    expect(
      await updateWith({
        milestoneId: 'milestone-1',
        delegateId: 'agent-1',
        addLabelIds: ['label-1'],
        removeLabelIds: ['label-2'],
        sortOrder: -3.5
      })
    ).toEqual({
      projectMilestoneId: 'milestone-1',
      delegateId: 'agent-1',
      addedLabelIds: ['label-1'],
      removedLabelIds: ['label-2'],
      sortOrder: -3.5
    });
  });

  it('clears fields with null', async () => {
    expect(
      await updateWith({ estimate: null, milestoneId: null, delegateId: null, dueDate: null })
    ).toEqual({ estimate: null, projectMilestoneId: null, delegateId: null, dueDate: null });
    expect(await updateWith({ assigneeId: null })).toEqual({ assigneeId: null });
    expect(await updateWith({ assigneeId: '' })).toEqual({ assigneeId: null });
  });

  it('refuses to replace and to add labels at once', async () => {
    await expect(updateWith({ labelIds: ['a'], addLabelIds: ['b'] })).rejects.toThrow(
      'either labelIds'
    );
    expect(linearCalls()).toEqual([]);
  });
});

describe('update_issues', () => {
  it('changes each issue once and returns the rows', async () => {
    let issues = [makeIssue(1), makeIssue(2)];
    setLinear({
      issueBatchUpdate: { success: true, issues },
      issues: issueStore(issues)
    });

    let output = await runTool(tools.updateIssuesTool, {
      issueIds: [uuid(1), uuid(2), uuid(1)],
      stateId: 'state-2'
    });

    let call = lastCall('IssueBatchUpdate')!;
    expect(call.variables).toEqual({
      ids: [uuid(1), uuid(2)],
      input: { stateId: 'state-2' }
    });
    expect(output.issues.map((issue: any) => issue.identifier)).toEqual(['ENG-1', 'ENG-2']);
    // Even if Linear counts the plain list once per issue.
    expect(estimateComplexity(call.query) * 50).toBeLessThan(MAX_QUERY_COMPLEXITY);
  });

  it('takes 1 to 50 UUIDs and at least one change', async () => {
    let parse = (issueIds: string[]) =>
      tools.updateIssuesTool.inputSchema.safeParse({ issueIds, priority: 1 }).success;
    expect(parse([])).toBe(false);
    expect(parse(['ENG-1'])).toBe(false);
    expect(parse(Array.from({ length: 50 }, (_, i) => uuid(i)))).toBe(true);
    expect(parse(Array.from({ length: 51 }, (_, i) => uuid(i)))).toBe(false);

    setLinear({});
    await expect(runTool(tools.updateIssuesTool, { issueIds: [uuid(1)] })).rejects.toThrow(
      'at least one field'
    );
  });
});

describe('archive, unarchive and restore', () => {
  it.each([
    [tools.archiveIssueTool, 'issueArchive', 'IssueArchive'],
    [tools.unarchiveIssueTool, 'issueUnarchive', 'IssueUnarchive'],
    [tools.restoreIssueTool, 'issueUnarchive', 'IssueUnarchive']
  ] as const)('call the right mutation', async (tool, field, operation) => {
    setLinear({ [field]: { success: true, entity: makeIssue(1) }, issues: issueStore([]) });
    let output = await runTool(tool, { issueId: 'ENG-1' });
    expect(output).toMatchObject({ success: true, issue: { identifier: 'ENG-1' } });
    expect(lastCall(operation)?.variables).toEqual({ id: 'ENG-1' });
  });

  it('manage without the issue in the answer and report a refusal', async () => {
    setLinear({ issueArchive: { success: true, entity: null } });
    expect(await runTool(tools.archiveIssueTool, { issueId: 'ENG-1' })).toEqual({
      success: true,
      issue: null
    });

    setLinear({ issueArchive: { success: false, entity: null } });
    await expect(runTool(tools.archiveIssueTool, { issueId: 'ENG-1' })).rejects.toThrow(
      'did not confirm'
    );
  });
});
