import { readFileSync } from 'node:fs';
import {
  buildSchema,
  execute,
  type FieldNode,
  type FragmentDefinitionNode,
  type GraphQLObjectType,
  type GraphQLSchema,
  getNamedType,
  getOperationAST,
  isLeafType,
  type OperationDefinitionNode,
  parse,
  type SelectionSetNode,
  validate,
  valueFromASTUntyped
} from 'graphql';
import { expect } from 'vitest';

type Slates = typeof import('slates');

export type LinearCall = {
  operation: string;
  query: string;
  variables: Record<string, any>;
  complexity: number;
};

type Failure = { status: number; body: unknown; headers?: Record<string, string> };

export let MAX_QUERY_COMPLEXITY = 10_000;

export let linearSchema: GraphQLSchema = buildSchema(
  readFileSync(new URL('./linear-schema.graphql', import.meta.url), 'utf8')
);

/**
 * Linear's published rule (linear.app/developers/rate-limiting): 0.1 per property, 1 per
 * object, and a connection multiplies its children by the requested page size, or by 50.
 * Where the rule is vague this takes the dearer reading: `nodes` and `pageInfo` are
 * objects too and both are multiplied.
 */
export let estimateComplexity = (query: string, variables: Record<string, any> = {}) => {
  let document = parse(query);
  let fragments = new Map(
    document.definitions
      .filter((d): d is FragmentDefinitionNode => d.kind === 'FragmentDefinition')
      .map(d => [d.name.value, d])
  );
  let operation = getOperationAST(document) as OperationDefinitionNode;

  let costOf = (selections: SelectionSetNode, parent: GraphQLObjectType): number =>
    selections.selections.reduce((sum, selection) => {
      if (selection.kind === 'FragmentSpread') {
        return sum + costOf(fragments.get(selection.name.value)?.selectionSet as any, parent);
      }
      if (selection.kind === 'InlineFragment') {
        return sum + costOf(selection.selectionSet, parent);
      }
      return sum + costOfField(selection, parent);
    }, 0);

  let costOfField = (field: FieldNode, parent: GraphQLObjectType): number => {
    let definition = parent.getFields()[field.name.value]!;
    let type = getNamedType(definition.type);
    if (isLeafType(type) || !field.selectionSet) return 0.1;

    let children = costOf(field.selectionSet, type as GraphQLObjectType);
    if (!definition.args.some(arg => arg.name === 'first')) return 1 + children;

    let first = field.arguments?.find(arg => arg.name.value === 'first');
    let size = first ? valueFromASTUntyped(first.value, variables) : undefined;
    return 1 + ((size as number | undefined) ?? 50) * children;
  };

  let root =
    operation.operation === 'mutation'
      ? linearSchema.getMutationType()
      : linearSchema.getQueryType();
  return Math.ceil(costOf(operation.selectionSet, root!));
};

let calls: LinearCall[] = [];
let root: Record<string, unknown> = {};
let failures: Failure[] = [];
let tokenRequests: Record<string, string>[] = [];
let serverDate: string | undefined;
let slates: Slates;

// Answers like Linear would: refuses what the public schema refuses, and returns
// exactly the selected fields, so reading a field nobody asked for shows up as missing.
let adapter = async (config: any) => {
  let respond = (status: number, data: unknown, headers = {}) => {
    let response = {
      status,
      statusText: String(status),
      data,
      headers: { ...(serverDate ? { date: serverDate } : {}), ...headers },
      config,
      request: {}
    };
    if (status < 400) return response;
    throw Object.assign(new Error(`Request failed with status code ${status}`), {
      isAxiosError: true,
      config,
      response
    });
  };

  if (config.url === '/oauth/token') {
    tokenRequests.push(Object.fromEntries(new URLSearchParams(config.data)));
    let n = tokenRequests.length;
    return respond(200, {
      access_token: `access-${n}`,
      refresh_token: `refresh-${n}`,
      expires_in: 86399
    });
  }

  let { query, variables = {} } = JSON.parse(config.data);
  let document = parse(query);
  let problems = validate(linearSchema, document);
  if (problems.length > 0) {
    return respond(400, { errors: problems.map(({ message }) => ({ message })) });
  }

  let complexity = estimateComplexity(query, variables);
  calls.push({
    operation: getOperationAST(document)?.name?.value ?? '',
    query,
    variables,
    complexity
  });
  if (complexity > MAX_QUERY_COMPLEXITY) {
    return respond(400, { errors: [{ message: `Query too complex: ${complexity}` }] });
  }

  let failure = failures.shift();
  if (failure) return respond(failure.status, failure.body, failure.headers);

  let result = await execute({
    schema: linearSchema,
    document,
    rootValue: root,
    variableValues: variables
  });
  return respond(200, JSON.parse(JSON.stringify(result)));
};

/** For `vi.mock('slates', ...)`: the real module with a transport that never leaves the process. */
export let withFakeLinear = (actual: Slates): Slates => {
  slates = actual;
  return {
    ...actual,
    createAxios: config => {
      let instance = actual.createAxios(config);
      instance.defaults.adapter = adapter;
      return instance;
    }
  };
};

/** Sets what Linear knows. Values may be functions of the field's arguments. */
export let setLinear = (data: Record<string, unknown>, options: { date?: string } = {}) => {
  calls = [];
  failures = [];
  tokenRequests = [];
  root = { comments: page([]), ...data };
  serverDate = options.date;
};

export let failNextCall = (
  status: number,
  body: unknown,
  headers?: Record<string, string>
) => {
  failures.push({ status, body, headers });
};

export let linearCalls = () => calls;
export let linearTokenRequests = () => tokenRequests;
export let lastCall = (operation: string) =>
  calls.filter(call => call.operation === operation).at(-1);

let logger = { debug() {}, error() {}, info() {}, progress() {}, warn() {} } as any;

/** Runs a handler of the integration with the context which the hub would give it. */
export let runInContext = async (
  run: (context: any) => Promise<any>,
  input: Record<string, unknown> = {},
  auth: Record<string, unknown> = { token: 'test-token' }
): Promise<any> => {
  let context = new slates.SlateContext({}, input, auth, { key: 'linear' } as any, logger);
  return slates.runWithContext(context as any, () => run(context));
};

/** Runs a tool as the hub does and checks its output against its own schema. */
export let runTool = async (tool: any, input: Record<string, unknown>) => {
  let parsed = tool.inputSchema.parse(input);
  let result = await runInContext(context => tool.handleInvocation(context), parsed);
  // A key missing from the schema would be stripped here, and refused by strict MCP clients.
  expect(tool.outputSchema.parse(result.output)).toEqual(result.output);
  return result.output;
};

export let page = <T>(nodes: T[], hasNextPage = false, endCursor?: string) => ({
  nodes,
  pageInfo: { hasNextPage, endCursor: endCursor ?? (nodes.length ? 'end' : null) }
});

/** A connection which serves `all` page by page, with the index as the cursor. */
export let paged =
  <T>(all: T[]) =>
  ({ first = 50, after }: { first?: number; after?: string }) => {
    let start = after ? Number(after) : 0;
    let end = Math.min(start + first, all.length);
    return page(all.slice(start, end), end < all.length, String(end));
  };

let matches = (issue: any, { id, parent, updatedAt, and, or }: any): boolean =>
  (!id?.in || id.in.includes(issue.id)) &&
  !id?.nin?.includes(issue.id) &&
  (!parent || parent.id.in.includes(issue.parent?.id)) &&
  (!updatedAt?.gte || issue.updatedAt >= updatedAt.gte) &&
  (and ?? []).every((filter: any) => matches(issue, filter)) &&
  (!or?.length || or.some((filter: any) => matches(issue, filter)));

/** `Query.issues` over `all`, for the filters which the tests rely on. */
export let issueStore = (all: any[]) => (args: any) => {
  let found = all.filter(
    issue => matches(issue, args.filter ?? {}) && (args.includeArchived || !issue.archivedAt)
  );
  if (args.sort?.[0]?.updatedAt?.order) {
    found.sort((a, b) => a.updatedAt.localeCompare(b.updatedAt));
  }
  return paged(found)(args);
};

export let uuid = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;

export let makeIssue = (n: number, overrides: Record<string, unknown> = {}) => ({
  id: uuid(n),
  identifier: `ENG-${n}`,
  number: n,
  title: `Issue ${n}`,
  description: `About ${n}`,
  priority: 2,
  priorityLabel: 'High',
  estimate: 3,
  dueDate: '2026-12-31',
  url: `https://linear.app/acme/issue/ENG-${n}`,
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-02T00:00:00.000Z',
  archivedAt: null,
  canceledAt: null,
  completedAt: null,
  startedAt: '2026-12-01T12:00:00.000Z',
  trashed: null,
  sortOrder: -12.5,
  subIssueSortOrder: null,
  team: { id: 'team-1', name: 'Engineering', key: 'ENG' },
  state: { id: 'state-1', name: 'Doing', type: 'started', color: '#ff0' },
  assignee: {
    id: 'user-1',
    name: 'Ada Lovelace',
    displayName: 'ada',
    email: 'ada@example.com',
    avatarUrl: 'https://example.com/ada.png'
  },
  creator: { id: 'user-2', name: 'Alan Turing', email: 'alan@example.com' },
  delegate: null,
  project: { id: 'project-1', name: 'Apollo', url: 'https://linear.app/acme/project/a' },
  projectMilestone: null,
  cycle: null,
  parent: null,
  labelIds: ['label-1'],
  labels: page([{ id: 'label-1', name: 'Bug', color: '#f00' }]),
  children: page([]),
  comments: page([]),
  attachments: page([]),
  ...overrides
});

export let makeTeam = (n: number, overrides: Record<string, unknown> = {}) => ({
  id: `team-${n}`,
  name: `Team ${n}`,
  key: `T${n}`,
  private: false,
  timezone: 'Europe/Vienna',
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
  issueEstimationType: 'fibonacci',
  issueEstimationAllowZero: false,
  issueEstimationExtended: false,
  cycleDuration: 2,
  cycleStartDay: 1,
  cycleCooldownTime: 0,
  cyclesEnabled: true,
  triageEnabled: false,
  states: page([]),
  labels: page([]),
  members: page([]),
  ...overrides
});

export let makeComment = (n: number, overrides: Record<string, unknown> = {}) => ({
  id: uuid(n),
  body: `Comment ${n}`,
  url: `https://linear.app/acme/issue/ENG-1#comment-${n}`,
  createdAt: '2026-12-03T00:00:00.000Z',
  updatedAt: '2026-12-03T00:00:00.000Z',
  user: makeIssue(1).assignee,
  issue: { id: uuid(1), identifier: 'ENG-1', title: 'Issue 1' },
  ...overrides
});
