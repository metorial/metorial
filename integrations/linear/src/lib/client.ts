import { ServiceError } from '@lowerdeck/error';
import { createAxios } from 'slates';
import { linearApiError, linearErrorMapping, linearGraphQLError } from './errors';
import { isDone } from './issue-row';

// Linear returns at most 250 results a page and refuses queries above 10,000 points:
// 0.1 per property, 1 per object, and a list multiplies its content by the page size,
// or by 50 when none is given (https://linear.app/developers/rate-limiting). Nested
// lists therefore always state a size.
export let MAX_PAGE_SIZE = 250;
let ROW_LABELS = 10;
let ROW_TEAMS = 10;
let BATCH_LABELS = 50;
let ALL_LABELS = 100;
let LABELS_CHUNK = 50;
let TEAMS_CHUNK = 15;
let MAX_COUNT_PAGES = 4;
let MAX_BOOTSTRAP_PAGES = 20;

export let pageSize = (first: number | undefined, fallback = 50) =>
  first ? Math.min(Math.max(Math.trunc(first), 1), MAX_PAGE_SIZE) : fallback;

type ProjectStatus = {
  id: string;
  name: string;
  type: string;
  position: number;
  archivedAt: string | null;
};

export class LinearClient {
  private axios: ReturnType<typeof createAxios>;

  constructor(token: string) {
    this.axios = createAxios({
      baseURL: 'https://api.linear.app',
      headers: {
        Authorization: token.startsWith('lin_api_') ? token : `Bearer ${token}`,
        'Content-Type': 'application/json'
      },
      errorMapping: linearErrorMapping
    });
  }

  async query<T = any>(queryString: string, variables?: Record<string, any>): Promise<T> {
    return (await this.queryWithTime<T>(queryString, variables)).data;
  }

  /** Also returns Linear's clock at the moment the request was sent. */
  async queryWithTime<T = any>(
    queryString: string,
    variables?: Record<string, any>
  ): Promise<{ data: T; serverTime: string }> {
    let sentAt = Date.now();
    try {
      let response = await this.axios.post('/graphql', {
        query: queryString,
        variables
      });

      if (response.data?.errors?.length) {
        throw linearGraphQLError(response.data, response.headers);
      }

      let now = Date.now();
      let answeredAt = Date.parse(response.headers?.date ?? '') || now;
      return {
        data: response.data?.data,
        serverTime: new Date(answeredAt - (now - sentAt)).toISOString()
      };
    } catch (error) {
      if (error instanceof ServiceError) {
        throw error;
      }

      throw linearApiError(error);
    }
  }

  // List rows ask only for the first few labels or teams, because every nested list is paid
  // for once per row. These read the full list for the few rows that have more.
  private async completeLabels(issues: any[]): Promise<any[]> {
    return this.completeRows(
      issues,
      issue =>
        issue.labels?.nodes?.length >= ROW_LABELS &&
        issue.labelIds?.length > issue.labels.nodes.length,
      LABELS_CHUNK,
      `
      query IssueLabelsComplete($ids: [ID!], $first: Int) {
        rows: issues(filter: { id: { in: $ids } }, first: $first, includeArchived: true) {
          nodes {
            id
            ${issueLabels(ALL_LABELS)}
          }
        }
      }
    `
    );
  }

  private async completeTeams(projects: any[]): Promise<any[]> {
    return this.completeRows(
      projects,
      project => project.teams?.pageInfo?.hasNextPage,
      TEAMS_CHUNK,
      `
      query ProjectTeamsComplete($ids: [ID!], $first: Int) {
        rows: projects(filter: { id: { in: $ids } }, first: $first, includeArchived: true) {
          nodes {
            id
            ${projectTeams(MAX_PAGE_SIZE)}
          }
        }
      }
    `
    );
  }

  private async completeRows(
    rows: any[],
    isShort: (row: any) => boolean,
    chunk: number,
    query: string
  ) {
    let ids = rows.filter(isShort).map(row => row.id);
    let complete = new Map<string, any>();
    for (let start = 0; start < ids.length; start += chunk) {
      let some = ids.slice(start, start + chunk);
      let data = await this.query(query, { ids: some, first: some.length });
      for (let row of data.rows?.nodes || []) complete.set(row.id, row);
    }
    return rows.map(row => ({ ...row, ...complete.get(row.id) }));
  }

  // Linear has no counters on an issue. Counting inside each row would multiply the price
  // of a page, so this counts for all rows at once: at most 1,700 points per 250 entries.
  // The rows are good without it, so whatever goes wrong here only leaves counts out.
  private async countChildren(issues: any[]): Promise<any[]> {
    if (issues.length === 0) return issues;

    let ids = issues.map(issue => issue.id);
    let counts = new Map(
      ids.map(id => [id, { subIssueCount: 0, subIssueDoneCount: 0, commentCount: 0 }])
    );
    let next: Record<string, string | undefined> = {};
    let open = { children: true, comments: true };

    for (let page = 0; page < MAX_COUNT_PAGES && (open.children || open.comments); page++) {
      let data: any;
      try {
        data = await this.query(
          `
          query IssueCounts(
            $ids: [ID!]
            $first: Int
            $afterChild: String
            $afterComment: String
            $withChildren: Boolean!
            $withComments: Boolean!
          ) {
            children: issues(
              filter: { parent: { id: { in: $ids } } }
              first: $first
              after: $afterChild
            ) @include(if: $withChildren) {
              nodes { parent { id } state { type } }
              pageInfo { hasNextPage endCursor }
            }
            comments(
              filter: { issue: { id: { in: $ids } } }
              first: $first
              after: $afterComment
            ) @include(if: $withComments) {
              nodes { issueId }
              pageInfo { hasNextPage endCursor }
            }
          }
        `,
          {
            ids,
            first: MAX_PAGE_SIZE,
            afterChild: next.children,
            afterComment: next.comments,
            withChildren: open.children,
            withComments: open.comments
          }
        );
      } catch {
        break;
      }

      for (let child of data.children?.nodes || []) {
        let count = counts.get(child.parent?.id);
        if (!count) continue;
        count.subIssueCount++;
        if (isDone(child)) count.subIssueDoneCount++;
      }
      for (let comment of data.comments?.nodes || []) {
        let count = counts.get(comment.issueId);
        if (count) count.commentCount++;
      }
      for (let list of ['children', 'comments'] as const) {
        open[list] = data[list]?.pageInfo?.hasNextPage ?? false;
        next[list] = data[list]?.pageInfo?.endCursor;
      }
    }

    return issues.map(issue => {
      let { commentCount, ...subIssues } = counts.get(issue.id)!;
      return {
        ...issue,
        counts: {
          ...(open.children ? {} : subIssues),
          ...(open.comments ? {} : { commentCount })
        }
      };
    });
  }

  private async completeIssues(issues: any[], includeCounts = false): Promise<any[]> {
    let complete = await this.completeLabels(issues);
    return includeCounts ? this.countChildren(complete) : complete;
  }

  // ─── Issues ───

  async createIssue(input: Record<string, any>, detailed?: boolean) {
    let data = await this.query(
      `
      mutation IssueCreate($input: IssueCreateInput!) {
        issueCreate(input: $input) {
          success
          issue {
            ${issueFields(ALL_LABELS, { detailed })}
          }
        }
      }
    `,
      { input }
    );
    return data.issueCreate;
  }

  async updateIssue(issueId: string, input: Record<string, any>, detailed?: boolean) {
    let data = await this.query(
      `
      mutation IssueUpdate($id: String!, $input: IssueUpdateInput!) {
        issueUpdate(id: $id, input: $input) {
          success
          issue {
            ${issueFields(ALL_LABELS, { detailed })}
          }
        }
      }
    `,
      { id: issueId, input }
    );
    return data.issueUpdate;
  }

  async deleteIssue(issueId: string) {
    let data = await this.query(
      `
      mutation IssueDelete($id: String!) {
        issueDelete(id: $id) {
          success
        }
      }
    `,
      { id: issueId }
    );
    return data.issueDelete;
  }

  /** `issueIds` must be 1 to 50 distinct UUIDs. */
  async updateIssues(issueIds: string[], input: Record<string, any>, detailed?: boolean) {
    let data = await this.query(
      `
      mutation IssueBatchUpdate($ids: [UUID!]!, $input: IssueUpdateInput!) {
        issueBatchUpdate(ids: $ids, input: $input) {
          success
          issues {
            ${issueFields(BATCH_LABELS, { includeDescription: false, detailed })}
          }
        }
      }
    `,
      { ids: issueIds, input }
    );
    return data.issueBatchUpdate;
  }

  async archiveIssue(issueId: string) {
    let data = await this.query(
      `
      mutation IssueArchive($id: String!) {
        issueArchive(id: $id) {
          success
        }
      }
    `,
      { id: issueId }
    );
    return data.issueArchive;
  }

  async unarchiveIssue(issueId: string) {
    let data = await this.query(
      `
      mutation IssueUnarchive($id: String!) {
        issueUnarchive(id: $id) {
          success
        }
      }
    `,
      { id: issueId }
    );
    return data.issueUnarchive;
  }

  async getIssue(issueId: string, detailed?: boolean) {
    let data = await this.query(
      `
      query Issue($id: String!) {
        issue(id: $id) {
          ${issueFields(ALL_LABELS, { detailed: true })}
          children(first: ${detailed ? MAX_PAGE_SIZE : 50}) {
            nodes {
              id
              identifier
              title
              priority
              state { id name type color }
              assignee { id name avatarUrl }
            }
            pageInfo { hasNextPage }
          }
          comments(first: 50) {
            nodes {
              id
              body
              createdAt
              user { id name displayName email }
            }
            pageInfo { hasNextPage }
          }
          ${
            detailed
              ? `attachments(first: ${MAX_PAGE_SIZE}) {
                  nodes {
                    ${ATTACHMENT_FIELDS}
                  }
                  pageInfo { hasNextPage }
                }`
              : ''
          }
        }
      }
    `,
      { id: issueId }
    );
    return data.issue;
  }

  async listIssues(params: {
    teamId?: string;
    assigneeId?: string;
    projectId?: string;
    cycleId?: string;
    stateId?: string;
    first?: number;
    after?: string;
    includeArchived?: boolean;
    includeDescription?: boolean;
    detailed?: boolean;
    includeCounts?: boolean;
    orderBy?: 'createdAt' | 'updatedAt';
    filter?: Record<string, any>;
  }) {
    let filter: Record<string, any> = params.filter || {};
    if (params.teamId) filter.team = { id: { eq: params.teamId } };
    if (params.assigneeId) filter.assignee = { id: { eq: params.assigneeId } };
    if (params.projectId) filter.project = { id: { eq: params.projectId } };
    if (params.cycleId) filter.cycle = { id: { eq: params.cycleId } };
    if (params.stateId) filter.state = { id: { eq: params.stateId } };

    let data = await this.query(
      `
      query Issues(
        $filter: IssueFilter
        $first: Int
        $after: String
        $includeArchived: Boolean
        $orderBy: PaginationOrderBy
      ) {
        issues(
          filter: $filter
          first: $first
          after: $after
          includeArchived: $includeArchived
          orderBy: $orderBy
        ) {
          nodes {
            ${issueFields(ROW_LABELS, params)}
          }
          pageInfo {
            hasNextPage
            endCursor
          }
        }
      }
    `,
      {
        filter: Object.keys(filter).length > 0 ? filter : undefined,
        first: pageSize(params.first),
        after: params.after,
        includeArchived: params.includeArchived,
        orderBy: params.orderBy
      }
    );
    return {
      ...data.issues,
      nodes: await this.completeIssues(data.issues?.nodes || [], params.includeCounts)
    };
  }

  // Oldest change first, so an issue that changes while somebody pages moves to the end
  // and is read again instead of being skipped.
  async listIssueChanges(params: {
    filter: Record<string, any>;
    first?: number;
    includeDescription?: boolean;
    detailed?: boolean;
    includeCounts?: boolean;
  }) {
    let { data, serverTime } = await this.queryWithTime(
      `
      query IssueChanges($filter: IssueFilter, $first: Int, $sort: [IssueSortInput!]) {
        issues(filter: $filter, first: $first, sort: $sort, includeArchived: true) {
          nodes {
            ${issueFields(ROW_LABELS, { ...params, includeDescription: params.includeDescription ?? false })}
          }
          pageInfo {
            hasNextPage
          }
        }
      }
    `,
      {
        filter: params.filter,
        first: pageSize(params.first),
        sort: [{ updatedAt: { order: 'Ascending' } }]
      }
    );
    return {
      nodes: await this.completeIssues(data.issues?.nodes || [], params.includeCounts),
      hasNextPage: data.issues?.pageInfo?.hasNextPage || false,
      serverTime
    };
  }

  async searchIssues(
    query: string,
    params?: {
      first?: number;
      after?: string;
      teamId?: string;
      includeArchived?: boolean;
      includeDescription?: boolean;
      detailed?: boolean;
    }
  ) {
    let filter: Record<string, any> | undefined;
    if (params?.teamId) {
      filter = { team: { id: { eq: params.teamId } } };
    }

    let data = await this.query(
      `
      query IssueSearch($term: String!, $first: Int, $after: String, $includeArchived: Boolean, $filter: IssueFilter) {
        searchIssues(term: $term, first: $first, after: $after, includeArchived: $includeArchived, filter: $filter) {
          nodes {
            ${issueFields(ROW_LABELS, params)}
          }
          pageInfo {
            hasNextPage
            endCursor
          }
        }
      }
    `,
      {
        term: query,
        first: pageSize(params?.first),
        after: params?.after,
        includeArchived: params?.includeArchived,
        filter
      }
    );
    return {
      ...data.searchIssues,
      nodes: await this.completeIssues(data.searchIssues?.nodes || [])
    };
  }

  // ─── Projects ───

  async createProject(input: Record<string, any>) {
    let data = await this.query(
      `
      mutation ProjectCreate($input: ProjectCreateInput!) {
        projectCreate(input: $input) {
          success
          project {
            ${projectFields(MAX_PAGE_SIZE)}
            status { name }
          }
        }
      }
    `,
      { input }
    );
    return data.projectCreate;
  }

  async updateProject(projectId: string, input: Record<string, any>) {
    let data = await this.query(
      `
      mutation ProjectUpdate($id: String!, $input: ProjectUpdateInput!) {
        projectUpdate(id: $id, input: $input) {
          success
          project {
            ${projectFields(MAX_PAGE_SIZE)}
            status { name }
          }
        }
      }
    `,
      { id: projectId, input }
    );
    return data.projectUpdate;
  }

  /** `current` is the status of the project, if one is given. */
  async getProjectStatuses(
    projectId?: string
  ): Promise<{ all: ProjectStatus[]; current?: ProjectStatus }> {
    let fields = '{ id name type position archivedAt }';
    let data = await this.query(
      `
      query ProjectStatuses($id: String!, $withProject: Boolean!) {
        organization {
          projectStatuses ${fields}
        }
        project(id: $id) @include(if: $withProject) {
          status ${fields}
        }
      }
    `,
      { id: projectId ?? '', withProject: projectId !== undefined }
    );
    return { all: data.organization.projectStatuses, current: data.project?.status };
  }

  async deleteProject(projectId: string) {
    let data = await this.query(
      `
      mutation ProjectDelete($id: String!) {
        projectDelete(id: $id) {
          success
        }
      }
    `,
      { id: projectId }
    );
    return data.projectDelete;
  }

  async getProject(projectId: string, includeMilestones?: boolean) {
    let data = await this.query(
      `
      query Project($id: String!) {
        project(id: $id) {
          ${projectFields(MAX_PAGE_SIZE)}
            status { name }
          ${
            includeMilestones
              ? `projectMilestones(first: ${MAX_PAGE_SIZE}) {
                  nodes { id name targetDate sortOrder }
                }`
              : ''
          }
          issues(first: 50) {
            nodes {
              id
              identifier
              title
              priority
              state { id name type }
              assignee { id name email }
            }
            pageInfo { hasNextPage }
          }
        }
      }
    `,
      { id: projectId }
    );
    return data.project;
  }

  async listProjects(params?: {
    first?: number;
    after?: string;
    filter?: Record<string, any>;
  }) {
    let data = await this.query(
      `
      query Projects($first: Int, $after: String, $filter: ProjectFilter) {
        projects(first: $first, after: $after, filter: $filter) {
          nodes {
            ${projectFields(ROW_TEAMS)}
          }
          pageInfo {
            hasNextPage
            endCursor
          }
        }
      }
    `,
      {
        first: pageSize(params?.first),
        after: params?.after,
        filter: params?.filter
      }
    );
    return {
      ...data.projects,
      nodes: await this.completeTeams(data.projects?.nodes || [])
    };
  }

  // ─── Cycles ───

  async createCycle(input: Record<string, any>) {
    let data = await this.query(
      `
      mutation CycleCreate($input: CycleCreateInput!) {
        cycleCreate(input: $input) {
          success
          cycle {
            ${CYCLE_FIELDS}
          }
        }
      }
    `,
      { input }
    );
    return data.cycleCreate;
  }

  async updateCycle(cycleId: string, input: Record<string, any>) {
    let data = await this.query(
      `
      mutation CycleUpdate($id: String!, $input: CycleUpdateInput!) {
        cycleUpdate(id: $id, input: $input) {
          success
          cycle {
            ${CYCLE_FIELDS}
          }
        }
      }
    `,
      { id: cycleId, input }
    );
    return data.cycleUpdate;
  }

  async deleteCycle(cycleId: string) {
    let data = await this.query(
      `
      mutation CycleArchive($id: String!) {
        cycleArchive(id: $id) {
          success
        }
      }
    `,
      { id: cycleId }
    );
    return data.cycleArchive;
  }

  async getCycle(cycleId: string) {
    let data = await this.query(
      `
      query Cycle($id: String!) {
        cycle(id: $id) {
          ${CYCLE_FIELDS}
          issues {
            nodes {
              id
              identifier
              title
              priority
              state { id name type }
              assignee { id name email }
            }
          }
        }
      }
    `,
      { id: cycleId }
    );
    return data.cycle;
  }

  async listCycles(params?: {
    teamId?: string;
    first?: number;
    after?: string;
    filter?: Record<string, any>;
  }) {
    let filter: Record<string, any> = params?.filter || {};
    if (params?.teamId) filter.team = { id: { eq: params.teamId } };

    let data = await this.query(
      `
      query Cycles($first: Int, $after: String, $filter: CycleFilter) {
        cycles(first: $first, after: $after, filter: $filter) {
          nodes {
            ${CYCLE_FIELDS}
          }
          pageInfo {
            hasNextPage
            endCursor
          }
        }
      }
    `,
      {
        first: pageSize(params?.first),
        after: params?.after,
        filter: Object.keys(filter).length > 0 ? filter : undefined
      }
    );
    return data.cycles;
  }

  // ─── Teams ───

  async getTeam(teamId: string) {
    let data = await this.query(
      `
      query Team($id: String!) {
        team(id: $id) {
          ${TEAM_FIELDS}
          states(first: 50) {
            nodes {
              id
              name
              type
              color
              position
            }
            pageInfo { hasNextPage }
          }
          labels(first: 50) {
            nodes {
              id
              name
              color
            }
            pageInfo { hasNextPage }
          }
          members(first: 50) {
            nodes {
              id
              name
              email
              displayName
              avatarUrl
              active
            }
            pageInfo { hasNextPage }
          }
        }
      }
    `,
      { id: teamId }
    );
    return data.team;
  }

  async listTeams(params?: { first?: number; after?: string }) {
    let data = await this.query(
      `
      query Teams($first: Int, $after: String) {
        teams(first: $first, after: $after) {
          nodes {
            ${TEAM_FIELDS}
          }
          pageInfo {
            hasNextPage
            endCursor
          }
        }
      }
    `,
      {
        first: pageSize(params?.first),
        after: params?.after
      }
    );
    return data.teams;
  }

  // ─── Comments ───

  // Asks through the issue, which includes the comments on its description's text.
  async listComments(issueId: string, params?: { first?: number; after?: string }) {
    let data = await this.query(
      `
      query IssueComments($id: String!, $first: Int, $after: String) {
        issue(id: $id) {
          comments(first: $first, after: $after) {
            nodes {
              ${COMMENT_FIELDS}
            }
            pageInfo {
              hasNextPage
              endCursor
            }
          }
        }
      }
    `,
      { id: issueId, first: pageSize(params?.first), after: params?.after }
    );
    return data.issue.comments;
  }

  async createComment(input: Record<string, any>) {
    let data = await this.query(
      `
      mutation CommentCreate($input: CommentCreateInput!) {
        commentCreate(input: $input) {
          success
          comment {
            ${COMMENT_FIELDS}
          }
        }
      }
    `,
      { input }
    );
    return data.commentCreate;
  }

  async updateComment(commentId: string, input: Record<string, any>) {
    let data = await this.query(
      `
      mutation CommentUpdate($id: String!, $input: CommentUpdateInput!) {
        commentUpdate(id: $id, input: $input) {
          success
          comment {
            ${COMMENT_FIELDS}
          }
        }
      }
    `,
      { id: commentId, input }
    );
    return data.commentUpdate;
  }

  async deleteComment(commentId: string) {
    let data = await this.query(
      `
      mutation CommentDelete($id: String!) {
        commentDelete(id: $id) {
          success
        }
      }
    `,
      { id: commentId }
    );
    return data.commentDelete;
  }

  // ─── Labels ───

  async createLabel(input: Record<string, any>) {
    let data = await this.query(
      `
      mutation IssueLabelCreate($input: IssueLabelCreateInput!) {
        issueLabelCreate(input: $input) {
          success
          issueLabel {
            ${LABEL_FIELDS}
          }
        }
      }
    `,
      { input }
    );
    return data.issueLabelCreate;
  }

  async updateLabel(labelId: string, input: Record<string, any>) {
    let data = await this.query(
      `
      mutation IssueLabelUpdate($id: String!, $input: IssueLabelUpdateInput!) {
        issueLabelUpdate(id: $id, input: $input) {
          success
          issueLabel {
            ${LABEL_FIELDS}
          }
        }
      }
    `,
      { id: labelId, input }
    );
    return data.issueLabelUpdate;
  }

  async deleteLabel(labelId: string) {
    let data = await this.query(
      `
      mutation IssueLabelDelete($id: String!) {
        issueLabelDelete(id: $id) {
          success
        }
      }
    `,
      { id: labelId }
    );
    return data.issueLabelDelete;
  }

  async listLabels(params?: { teamId?: string; first?: number; after?: string }) {
    let filter: Record<string, any> | undefined;
    if (params?.teamId) filter = { team: { id: { eq: params.teamId } } };

    let data = await this.query(
      `
      query IssueLabels($first: Int, $after: String, $filter: IssueLabelFilter) {
        issueLabels(first: $first, after: $after, filter: $filter) {
          nodes {
            ${LABEL_FIELDS}
          }
          pageInfo {
            hasNextPage
            endCursor
          }
        }
      }
    `,
      {
        first: pageSize(params?.first),
        after: params?.after,
        filter
      }
    );
    return data.issueLabels;
  }

  // ─── Documents ───

  async createDocument(input: Record<string, any>) {
    let data = await this.query(
      `
      mutation DocumentCreate($input: DocumentCreateInput!) {
        documentCreate(input: $input) {
          success
          document {
            ${DOCUMENT_FIELDS}
          }
        }
      }
    `,
      { input }
    );
    return data.documentCreate;
  }

  async updateDocument(documentId: string, input: Record<string, any>) {
    let data = await this.query(
      `
      mutation DocumentUpdate($id: String!, $input: DocumentUpdateInput!) {
        documentUpdate(id: $id, input: $input) {
          success
          document {
            ${DOCUMENT_FIELDS}
          }
        }
      }
    `,
      { id: documentId, input }
    );
    return data.documentUpdate;
  }

  async deleteDocument(documentId: string) {
    let data = await this.query(
      `
      mutation DocumentDelete($id: String!) {
        documentDelete(id: $id) {
          success
        }
      }
    `,
      { id: documentId }
    );
    return data.documentDelete;
  }

  async getDocument(documentId: string) {
    let data = await this.query(
      `
      query Document($id: String!) {
        document(id: $id) {
          ${DOCUMENT_FIELDS}
        }
      }
    `,
      { id: documentId }
    );
    return data.document;
  }

  async listDocuments(params?: {
    first?: number;
    after?: string;
    filter?: Record<string, any>;
  }) {
    let data = await this.query(
      `
      query Documents($first: Int, $after: String, $filter: DocumentFilter) {
        documents(first: $first, after: $after, filter: $filter) {
          nodes {
            ${DOCUMENT_FIELDS}
          }
          pageInfo {
            hasNextPage
            endCursor
          }
        }
      }
    `,
      {
        first: pageSize(params?.first),
        after: params?.after,
        filter: params?.filter
      }
    );
    return data.documents;
  }

  // ─── Users ───

  async getViewer() {
    let data = await this.query(`
      query Viewer {
        viewer {
          ${USER_FIELDS}
          organization {
            id
            name
            urlKey
          }
        }
      }
    `);
    return data.viewer;
  }

  async getUser(userId: string) {
    let data = await this.query(
      `
      query User($id: String!) {
        user(id: $id) {
          ${USER_FIELDS}
        }
      }
    `,
      { id: userId }
    );
    return data.user;
  }

  async listUsers(params?: { first?: number; after?: string }) {
    let data = await this.query(
      `
      query Users($first: Int, $after: String) {
        users(first: $first, after: $after) {
          nodes {
            ${USER_FIELDS}
          }
          pageInfo {
            hasNextPage
            endCursor
          }
        }
      }
    `,
      {
        first: pageSize(params?.first),
        after: params?.after
      }
    );
    return data.users;
  }

  // ─── Workspace ───

  // Several queries, because together they would exceed the limit for one.
  async getBootstrap() {
    let { data, serverTime } = await this.queryWithTime(
      `
      query BootstrapViewer($first: Int) {
        viewer {
          ${USER_FIELDS}
          teams(first: $first) {
            nodes {
              ${TEAM_FIELDS}
              parent { id }
              defaultIssueState { id }
              triageIssueState { id }
              activeCycle { id }
            }
            pageInfo { hasNextPage }
          }
        }
        organization {
          id
          name
          urlKey
          logoUrl
        }
      }
    `,
      { first: MAX_PAGE_SIZE }
    );

    let teams = data.viewer.teams.nodes as any[];
    let ofMyTeams = { team: { id: { in: teams.map(team => team.id) } } };
    let none = { nodes: [] as any[], isComplete: true };

    let [states, labels, users, projects, cycles] = await Promise.all([
      teams.length === 0
        ? none
        : this.collect(
            `
            query BootstrapStates($filter: WorkflowStateFilter, $first: Int, $after: String) {
              rows: workflowStates(filter: $filter, first: $first, after: $after) {
                nodes { id name type color position team { id } }
                pageInfo { hasNextPage endCursor }
              }
            }
          `,
            ofMyTeams
          ),
      this.collect(
        `
        query BootstrapLabels($filter: IssueLabelFilter, $first: Int, $after: String) {
          rows: issueLabels(filter: $filter, first: $first, after: $after) {
            nodes { id name description color isGroup team { id } parent { id } }
            pageInfo { hasNextPage endCursor }
          }
        }
      `,
        teams.length === 0
          ? { team: { null: true } }
          : { or: [{ team: { null: true } }, ofMyTeams] }
      ),
      this.collect(
        `
        query BootstrapUsers($first: Int, $after: String) {
          rows: users(first: $first, after: $after) {
            nodes { id name displayName email avatarUrl active guest app }
            pageInfo { hasNextPage endCursor }
          }
        }
      `
      ),
      teams.length === 0
        ? none
        : this.collect(
            `
            query BootstrapProjects($filter: ProjectFilter, $first: Int, $after: String) {
              rows: projects(filter: $filter, first: $first, after: $after) {
                nodes {
                  id
                  name
                  icon
                  color
                  url
                  progress
                  startDate
                  targetDate
                  status { id name type color }
                  lead { id }
                  ${projectTeams(ROW_TEAMS)}
                }
                pageInfo { hasNextPage endCursor }
              }
            }
          `,
            {
              status: { type: { nin: ['completed', 'canceled'] } },
              accessibleTeams: { some: { id: ofMyTeams.team.id } }
            }
          ),
      teams.length === 0
        ? none
        : this.collect(
            `
            query BootstrapCycles($filter: CycleFilter, $first: Int, $after: String) {
              rows: cycles(filter: $filter, first: $first, after: $after) {
                nodes {
                  id
                  name
                  number
                  startsAt
                  endsAt
                  progress
                  isActive
                  isNext
                  team { id }
                }
                pageInfo { hasNextPage endCursor }
              }
            }
          `,
            { ...ofMyTeams, or: [{ isActive: { eq: true } }, { isNext: { eq: true } }] }
          )
    ]);

    let complete = {
      teams: !data.viewer.teams.pageInfo.hasNextPage,
      workflowStates: states.isComplete,
      labels: labels.isComplete,
      users: users.isComplete,
      projects: projects.isComplete,
      cycles: cycles.isComplete
    };
    return {
      serverTime,
      viewer: data.viewer,
      organization: data.organization,
      teams,
      states: states.nodes,
      labels: labels.nodes,
      users: users.nodes,
      projects: await this.completeTeams(projects.nodes),
      cycles: cycles.nodes,
      truncated: Object.entries(complete)
        .filter(([, isComplete]) => !isComplete)
        .map(([name]) => name)
    };
  }

  private async collect(query: string, filter?: Record<string, any>) {
    let nodes: any[] = [];
    let after: string | undefined;
    for (let page = 0; page < MAX_BOOTSTRAP_PAGES; page++) {
      let { rows } = await this.query(query, { filter, first: MAX_PAGE_SIZE, after });
      nodes.push(...rows.nodes);
      if (!rows.pageInfo.hasNextPage) return { nodes, isComplete: true };
      after = rows.pageInfo.endCursor;
    }
    return { nodes, isComplete: false };
  }

  // ─── Workflow States ───

  async listWorkflowStates(params?: { teamId?: string; first?: number; after?: string }) {
    let filter: Record<string, any> | undefined;
    if (params?.teamId) filter = { team: { id: { eq: params.teamId } } };

    let data = await this.query(
      `
      query WorkflowStates($first: Int, $after: String, $filter: WorkflowStateFilter) {
        workflowStates(first: $first, after: $after, filter: $filter) {
          nodes {
            id
            name
            type
            color
            position
            team {
              id
              name
              key
            }
          }
          pageInfo {
            hasNextPage
            endCursor
          }
        }
      }
    `,
      {
        first: pageSize(params?.first, MAX_PAGE_SIZE),
        after: params?.after,
        filter
      }
    );
    return data.workflowStates;
  }

  // ─── Webhooks ───

  async createWebhook(input: Record<string, any>) {
    let data = await this.query(
      `
      mutation WebhookCreate($input: WebhookCreateInput!) {
        webhookCreate(input: $input) {
          success
          webhook {
            id
            enabled
            url
            secret
            resourceTypes
            allPublicTeams
            team {
              id
              name
            }
          }
        }
      }
    `,
      { input }
    );
    return data.webhookCreate;
  }

  async deleteWebhook(webhookId: string) {
    let data = await this.query(
      `
      mutation WebhookDelete($id: String!) {
        webhookDelete(id: $id) {
          success
        }
      }
    `,
      { id: webhookId }
    );
    return data.webhookDelete;
  }

  // ─── Attachments ───

  async createAttachment(input: Record<string, any>) {
    let data = await this.query(
      `
      mutation AttachmentCreate($input: AttachmentCreateInput!) {
        attachmentCreate(input: $input) {
          success
          attachment {
            ${ATTACHMENT_FIELDS}
            issue { identifier }
          }
        }
      }
    `,
      { input }
    );
    return data.attachmentCreate;
  }

  async deleteAttachment(attachmentId: string) {
    let data = await this.query(
      `
      mutation AttachmentDelete($id: String!) {
        attachmentDelete(id: $id) {
          success
        }
      }
    `,
      { id: attachmentId }
    );
    return data.attachmentDelete;
  }
}

// ─── Field Fragments ───

let issueLabels = (first: number) => `
  labels(first: ${first}) {
    nodes {
      id
      name
      color
    }
  }
`;

type IssueFieldChoice = { includeDescription?: boolean; detailed?: boolean };

let issueFields = (
  labels: number,
  { includeDescription = true, detailed = false }: IssueFieldChoice = {}
) => `
  id
  identifier
  title
  ${includeDescription ? 'description' : ''}
  priority
  priorityLabel
  estimate
  dueDate
  url
  createdAt
  updatedAt
  team {
    id
    name
  }
  state {
    id
    name
    ${detailed ? 'type color' : ''}
  }
  assignee {
    id
    name
    displayName
    ${detailed ? 'email avatarUrl' : ''}
  }
  project {
    id
    name
  }
  labelIds
  ${issueLabels(labels)}
  ${detailed ? ISSUE_DETAIL_FIELDS : ''}
`;

let ISSUE_DETAIL_FIELDS = `
  number
  sortOrder
  startedAt
  completedAt
  canceledAt
  archivedAt
  trashed
  creator {
    id
    name
  }
  delegate {
    id
    name
    displayName
    avatarUrl
  }
  projectMilestone {
    id
    name
  }
  cycle {
    id
    name
    number
  }
  parent {
    id
    identifier
  }
`;

let COMMENT_FIELDS = `
  id
  body
  url
  createdAt
  updatedAt
  editedAt
  parentId
  quotedText
  resolvedAt
  resolvingUser {
    id
  }
  user {
    id
    name
    email
    displayName
    avatarUrl
  }
  externalUser {
    displayName
    avatarUrl
  }
  botActor {
    name
    userDisplayName
    avatarUrl
  }
  issue {
    id
    identifier
    title
  }
`;

let ATTACHMENT_FIELDS = `
  id
  title
  subtitle
  url
  metadata
  sourceType
  createdAt
  updatedAt
  creator {
    id
    name
    displayName
  }
`;

let projectTeams = (first: number) => `
  teams(first: ${first}) {
    nodes {
      id
      name
      key
    }
    pageInfo {
      hasNextPage
    }
  }
`;

let projectFields = (teams: number) => `
  id
  name
  description
  url
  state
  progress
  startDate
  targetDate
  createdAt
  updatedAt
  archivedAt
  lead {
    id
    name
    email
  }
  ${projectTeams(teams)}
`;

let CYCLE_FIELDS = `
  id
  name
  number
  description
  startsAt
  endsAt
  completedAt
  progress
  createdAt
  updatedAt
  team {
    id
    name
    key
  }
`;

let TEAM_FIELDS = `
  id
  name
  key
  description
  color
  icon
  private
  createdAt
  updatedAt
  archivedAt
  timezone
  issueEstimationType
  issueEstimationAllowZero
  issueEstimationExtended
  cycleDuration
  cycleStartDay
  cycleCooldownTime
  cyclesEnabled
  triageEnabled
`;

let LABEL_FIELDS = `
  id
  name
  description
  color
  createdAt
  updatedAt
  isGroup
  team {
    id
    name
    key
  }
  parent {
    id
    name
  }
`;

let DOCUMENT_FIELDS = `
  id
  title
  content
  url
  icon
  color
  createdAt
  updatedAt
  creator {
    id
    name
    email
  }
  project {
    id
    name
  }
`;

let USER_FIELDS = `
  id
  name
  displayName
  email
  avatarUrl
  active
  admin
  guest
  createdAt
  updatedAt
  lastSeen
  url
`;
