import { describe, expect, it, vi } from 'vitest';
import { decodeChangeCursor } from './lib/change-cursor';
import {
  issueStore,
  lastCall,
  linearCalls,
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

let { listIssueChangesTool: tool } = await import('./tools');

let at = (second: number) => new Date(Date.UTC(2026, 11, 25, 10, 0, second)).toISOString();
let changed = (n: number, second: number, overrides = {}) =>
  makeIssue(n, { updatedAt: at(second), ...overrides });

let readAll = async (
  input: Record<string, unknown>,
  between: (pageNumber: number) => void = () => {}
) => {
  let ids: string[] = [];
  let output = await runTool(tool, input);
  ids.push(...output.issues.map((issue: any) => issue.issueId));
  for (let i = 1; output.hasNextPage; i++) {
    if (i > 50) throw new Error('The feed does not end');
    between(i);
    output = await runTool(tool, { ...input, cursor: output.nextCursor });
    ids.push(...output.issues.map((issue: any) => issue.issueId));
  }
  return { ids, last: output };
};

describe('list_issue_changes', () => {
  it('returns changes oldest first, with archived and trashed issues', async () => {
    setLinear({
      issues: issueStore([
        changed(1, 30),
        changed(2, 10, { archivedAt: at(10) }),
        changed(3, 20, { archivedAt: at(20), trashed: true }),
        changed(4, 5)
      ])
    });

    let output = await runTool(tool, { updatedAfter: at(10) });

    expect(output.issues.map((issue: any) => issue.identifier)).toEqual([
      'ENG-2',
      'ENG-3',
      'ENG-1'
    ]);
    expect(output.issues.map((issue: any) => issue.trashed)).toEqual([false, true, false]);
    expect(output.issues[0]).not.toHaveProperty('description');
    expect(output.hasNextPage).toBe(false);
  });

  it('loses nothing when many issues share one time', async () => {
    let all = [
      changed(1, 1),
      ...Array.from({ length: 23 }, (_, i) => changed(10 + i, 2)),
      changed(99, 3)
    ];
    setLinear({ issues: issueStore(all) });

    let { ids, last } = await readAll({ updatedAfter: at(0), first: 5 });

    expect(ids).toHaveLength(25);
    expect(new Set(ids)).toEqual(new Set(all.map(issue => issue.id)));
    expect(decodeChangeCursor(last.nextCursor)).toEqual({ time: at(3), seen: [uuid(99)] });
  });

  it('loses nothing when the last issue of a page changes before the next page', async () => {
    let all = Array.from({ length: 9 }, (_, i) => changed(i + 1, i + 1));
    setLinear({ issues: issueStore(all) });

    let { ids } = await readAll({ updatedAfter: at(0), first: 3 }, pageNumber => {
      if (pageNumber === 1) all[2]!.updatedAt = at(50);
    });

    expect(new Set(ids).size).toBe(9);
    // Read again with its new state, at the end.
    expect(ids.at(-1)).toBe(uuid(3));
  });

  it('returns an issue again when it changes after the cursor was made', async () => {
    let [x, y] = [changed(1, 1), changed(2, 0)];
    setLinear({ issues: issueStore([x, y]) });
    let { nextCursor } = await runTool(tool, { updatedAfter: at(0) });
    let poll = async () => {
      let output = await runTool(tool, { cursor: nextCursor });
      nextCursor = output.nextCursor;
      return output.issues.map((issue: any) => issue.issueId);
    };

    expect(await poll()).toEqual([]);
    x.updatedAt = at(10);
    y.updatedAt = at(20);
    expect(await poll()).toEqual([uuid(1), uuid(2)]);
    expect(await poll()).toEqual([]);
  });

  it('tells times apart which are one millisecond apart', async () => {
    let time = Date.parse(at(1));
    let all = [0, 0, 1].map((ms, i) =>
      makeIssue(i, { updatedAt: new Date(time + ms).toISOString() })
    );
    setLinear({ issues: issueStore(all) });

    let { nextCursor } = await runTool(tool, { updatedAfter: at(1), first: 1 });
    // The one read already changes within the next millisecond.
    all[0]!.updatedAt = new Date(time + 1).toISOString();
    let { issues } = await runTool(tool, { cursor: nextCursor });

    expect(issues.map((issue: any) => issue.issueId).sort()).toEqual([
      uuid(0),
      uuid(1),
      uuid(2)
    ]);
  });

  it('keeps its position on an empty page', async () => {
    setLinear({ issues: issueStore([]) });
    let { nextCursor } = await runTool(tool, { updatedAfter: '2026-12-25T11:00:00+01:00' });
    expect(decodeChangeCursor(nextCursor)).toEqual({ time: at(0), seen: [] });

    let again = await runTool(tool, { cursor: nextCursor });
    expect(again.nextCursor).toBe(nextCursor);
  });

  it('asks an empty round of the feed only once', async () => {
    setLinear({ issues: issueStore([]) });
    await runTool(tool, { updatedAfter: at(0), first: 100 });
    expect(linearCalls().map(call => call.operation)).toEqual(['IssueChanges']);
    expect(linearCalls()[0]?.complexity).toBeLessThan(3500);
  });

  it('passes the filters on and caps the page at 100', async () => {
    setLinear({ issues: page([]) });
    await runTool(tool, {
      updatedAfter: at(0),
      teamIds: ['team-1', 'team-2'],
      projectIds: ['project-1'],
      assigneeId: 'user-1',
      first: 500
    });
    expect(lastCall('IssueChanges')?.variables).toEqual({
      first: 100,
      sort: [{ updatedAt: { order: 'Ascending' } }],
      filter: {
        updatedAt: { gte: at(0) },
        team: { id: { in: ['team-1', 'team-2'] } },
        project: { id: { in: ['project-1'] } },
        assignee: { id: { eq: 'user-1' } }
      }
    });
  });

  it("returns Linear's time, not after the request was sent", async () => {
    setLinear({ issues: page([]) }, { date: 'Fri, 25 Dec 2026 10:00:07 GMT' });
    let { serverTime } = await runTool(tool, { updatedAfter: at(0) });
    let difference = Date.parse(at(7)) - Date.parse(serverTime);
    expect(difference).toBeGreaterThanOrEqual(0);
    expect(difference).toBeLessThan(2000);
  });

  it('refuses a missing start, a bad time, a bad cursor and a wrong order', async () => {
    setLinear({ issues: page([changed(1, 5), changed(2, 4)]) });
    await expect(runTool(tool, {})).rejects.toThrow('Provide updatedAfter or cursor');
    await expect(runTool(tool, { updatedAfter: 'soon' })).rejects.toThrow('ISO 8601');
    await expect(runTool(tool, { cursor: 'abc' })).rejects.toThrow('Invalid cursor');
    await expect(runTool(tool, { updatedAfter: at(0) })).rejects.toThrow('unexpected order');
  });
});
