import { beforeEach, describe, expect, it, vi } from 'vitest';

let requests: { path: string; params: URLSearchParams }[] = [];
let answer: { data: unknown; headers?: Record<string, string> } = { data: [] };

vi.mock('slates', async original => {
  let real: any = await original();
  let get = async (path: string, options?: { params?: URLSearchParams }) => {
    requests.push({ path, params: options?.params ?? new URLSearchParams() });
    return { headers: {}, ...answer };
  };
  return { ...real, createAxios: () => ({ get }) };
});

let slates: any = await import('slates');
let { provider } = await import('./index');
let { listIssuesTool, listIssueViewsTool } = await import('./tools');
let { nextCursor } = await import('./lib/pages');

let run = async (tool: any, input: Record<string, unknown> = {}) => {
  let context = new slates.SlateContext(
    { organizationSlug: 'acme', region: 'us' },
    tool.inputSchema.parse(input),
    { token: 'test-token' },
    { key: 'sentry' },
    { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, progress: () => {} }
  );
  let result = await slates.runWithContext(context, () => tool.handleInvocation(context));
  // A key missing from the schema would be stripped here.
  expect(tool.outputSchema.parse(result.output)).toEqual(result.output);
  return result.output;
};

let view = {
  id: 17,
  name: 'Payments in production',
  query: 'is:unresolved level:error',
  querySort: 'freq',
  projects: [4501, 4502],
  environments: ['production'],
  timeFilters: { period: '14d' },
  starred: true,
  stars: 3,
  createdBy: { id: '9', name: 'Ada Winter', email: 'ada@example.com' },
  dateCreated: '2026-12-01T10:00:00Z',
  dateUpdated: '2026-12-02T10:00:00Z',
  lastVisited: null
};

beforeEach(() => {
  requests = [];
  answer = { data: [] };
});

describe('list_issue_views', () => {
  it('is registered as a tool that only reads', () => {
    let tool: any = provider.actions.find((action: any) => action.key === 'list_issue_views');
    expect(tool.tags.readOnly).toBe(true);
  });

  it('returns everything that is needed to list the issues of a view', async () => {
    answer = { data: [view] };
    let { views } = await run(listIssueViewsTool);
    expect(requests[0]?.path).toBe('/organizations/acme/group-search-views/');
    expect(requests[0]?.params.toString()).toBe('per_page=100');
    expect(views).toEqual([
      expect.objectContaining({
        viewId: '17',
        name: 'Payments in production',
        query: 'is:unresolved level:error',
        sort: 'freq',
        projectIds: [4501, 4502],
        environments: ['production'],
        statsPeriod: '14d',
        isStarred: true,
        createdBy: 'Ada Winter'
      })
    ]);
    expect(JSON.stringify(views)).not.toContain('ada@example.com');
  });

  it('asks for the views of others, and for the next page', async () => {
    answer = {
      data: [view],
      headers: {
        link: '<https://us.sentry.io/x?cursor=0:0:1>; rel="previous"; results="false"; cursor="0:0:1", <https://us.sentry.io/x?cursor=0:100:0>; rel="next"; results="true"; cursor="0:100:0"'
      }
    };
    let output = await run(listIssueViewsTool, { createdBy: 'others', cursor: '0:0:0' });
    expect(requests[0]?.params.get('createdBy')).toBe('others');
    expect(requests[0]?.params.get('cursor')).toBe('0:0:0');
    expect(output.nextCursor).toBe('0:100:0');
  });

  it('takes a view with nothing in it, and an answer that is no list', async () => {
    answer = {
      data: [{ id: '1', name: null, projects: null, environments: [null], timeFilters: null }]
    };
    expect((await run(listIssueViewsTool)).views[0]).toMatchObject({
      viewId: '1',
      name: '',
      sort: 'date',
      projectIds: [],
      environments: [],
      isStarred: false
    });
    answer = { data: { detail: 'something else' } };
    expect((await run(listIssueViewsTool)).views).toEqual([]);
  });

  it('knows when there is no next page', () => {
    expect(nextCursor(undefined)).toBeUndefined();
    expect(
      nextCursor('<https://x>; rel="next"; results="false"; cursor="0:100:0"')
    ).toBeUndefined();
  });
});

describe('list_issues', () => {
  it('takes what a view has', async () => {
    await run(listIssuesTool, {
      query: 'is:unresolved',
      projectIds: [4501, 4502],
      environments: ['production', 'staging'],
      sort: 'trends',
      statsPeriod: '14d'
    });
    expect(requests[0]?.params.toString()).toBe(
      'query=is%3Aunresolved&project=4501&project=4502&sort=trends&statsPeriod=14d&environment=production&environment=staging'
    );
  });

  it('asks the same as before without the new fields', async () => {
    await run(listIssuesTool, { query: 'is:unresolved', sort: 'date' });
    expect(requests[0]?.params.toString()).toBe('query=is%3Aunresolved&sort=date');
  });
});
