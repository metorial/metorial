import { createAxios, getResponseHeaderValue } from '@slates/provider';
import { bitbucketApiError, bitbucketServiceError } from './errors';

type BitbucketRef = {
  name?: unknown;
  target?: {
    hash?: unknown;
  };
};

type BitbucketRefPage = {
  values?: BitbucketRef[];
};

let encodePathSegment = (value: string | number) => {
  let segment = String(value);
  if (
    !segment ||
    segment === '.' ||
    segment === '..' ||
    /[/\\]/.test(segment) ||
    /\p{Cc}/u.test(segment)
  ) {
    throw bitbucketServiceError(`Invalid path segment: ${JSON.stringify(segment)}`);
  }
  return encodeURIComponent(segment);
};

let encodeMultiSegmentPath = (path: string) =>
  path.split('/').map(encodePathSegment).join('/');

let encodeSourcePath = (path: string) => {
  let trimmed = path.replace(/^\/+/, '').replace(/\/+$/, '');
  return trimmed ? encodeMultiSegmentPath(trimmed) : '';
};

let bitbucketStringLiteral = (value: string) =>
  `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

export class Client {
  private api: ReturnType<typeof createAxios>;

  constructor(private params: { token: string; workspace: string }) {
    let authorization = params.token.startsWith('Basic ')
      ? params.token
      : `Bearer ${params.token}`;

    this.api = createAxios({
      baseURL: 'https://api.bitbucket.org/2.0',
      allowAbsoluteUrls: false,
      headers: {
        Authorization: authorization,
        'Content-Type': 'application/json'
      }
    });
    this.api.interceptors?.response.use(
      (response: any) => response,
      (error: unknown) => Promise.reject(bitbucketApiError(error))
    );
  }

  // ─── Repositories ───

  async listRepositories(opts?: {
    query?: string;
    page?: number;
    pageLen?: number;
    sort?: string;
  }) {
    let params: Record<string, string> = {};
    if (opts?.query) params.q = opts.query;
    if (opts?.page) params.page = String(opts.page);
    if (opts?.pageLen) params.pagelen = String(opts.pageLen);
    if (opts?.sort) params.sort = opts.sort;

    let response = await this.api.get(
      `/repositories/${encodePathSegment(this.params.workspace)}`,
      { params }
    );
    return response.data;
  }

  async getRepository(repoSlug: string) {
    let response = await this.api.get(this.getRepositoryPath(repoSlug));
    return response.data;
  }

  async createRepository(repoSlug: string, body: Record<string, any>) {
    let response = await this.api.post(`${this.getRepositoryPath(repoSlug)}`, body);
    return response.data;
  }

  async updateRepository(repoSlug: string, body: Record<string, any>) {
    let response = await this.api.put(`${this.getRepositoryPath(repoSlug)}`, body);
    return response.data;
  }

  async deleteRepository(repoSlug: string) {
    await this.api.delete(`${this.getRepositoryPath(repoSlug)}`);
  }

  async forkRepository(repoSlug: string, body: Record<string, any>) {
    let response = await this.api.post(`${this.getRepositoryPath(repoSlug)}/forks`, body);
    return response.data;
  }

  // ─── Pull Requests ───

  async listPullRequests(
    repoSlug: string,
    opts?: { state?: string; page?: number; pageLen?: number }
  ) {
    let params: Record<string, string> = {};
    if (opts?.state) params.state = opts.state;
    if (opts?.page) params.page = String(opts.page);
    if (opts?.pageLen) params.pagelen = String(opts.pageLen);

    let response = await this.api.get(`${this.getRepositoryPath(repoSlug)}/pullrequests`, {
      params
    });
    return response.data;
  }

  async getPullRequest(repoSlug: string, prId: number) {
    let response = await this.api.get(
      `${this.getRepositoryPath(repoSlug)}/pullrequests/${encodePathSegment(prId)}`
    );
    return response.data;
  }

  async createPullRequest(repoSlug: string, body: Record<string, any>) {
    let response = await this.api.post(
      `${this.getRepositoryPath(repoSlug)}/pullrequests`,
      body
    );
    return response.data;
  }

  async updatePullRequest(repoSlug: string, prId: number, body: Record<string, any>) {
    let response = await this.api.put(
      `${this.getRepositoryPath(repoSlug)}/pullrequests/${encodePathSegment(prId)}`,
      body
    );
    return response.data;
  }

  async approvePullRequest(repoSlug: string, prId: number) {
    let response = await this.api.post(
      `${this.getRepositoryPath(repoSlug)}/pullrequests/${encodePathSegment(prId)}/approve`
    );
    return response.data;
  }

  async unapprovePullRequest(repoSlug: string, prId: number) {
    await this.api.delete(
      `${this.getRepositoryPath(repoSlug)}/pullrequests/${encodePathSegment(prId)}/approve`
    );
  }

  async mergePullRequest(repoSlug: string, prId: number, body?: Record<string, any>) {
    let response = await this.api.post(
      `${this.getRepositoryPath(repoSlug)}/pullrequests/${encodePathSegment(prId)}/merge`,
      body || {}
    );
    return response.data;
  }

  async declinePullRequest(repoSlug: string, prId: number) {
    let response = await this.api.post(
      `${this.getRepositoryPath(repoSlug)}/pullrequests/${encodePathSegment(prId)}/decline`
    );
    return response.data;
  }

  async requestChanges(repoSlug: string, prId: number) {
    let response = await this.api.post(
      `${this.getRepositoryPath(repoSlug)}/pullrequests/${encodePathSegment(prId)}/request-changes`
    );
    return response.data;
  }

  async removeChangeRequest(repoSlug: string, prId: number) {
    await this.api.delete(
      `${this.getRepositoryPath(repoSlug)}/pullrequests/${encodePathSegment(prId)}/request-changes`
    );
  }

  // ─── Pull Request Comments ───

  async listPullRequestComments(
    repoSlug: string,
    prId: number,
    opts?: { page?: number; pageLen?: number }
  ) {
    let params: Record<string, string> = {};
    if (opts?.page) params.page = String(opts.page);
    if (opts?.pageLen) params.pagelen = String(opts.pageLen);

    let response = await this.api.get(
      `${this.getRepositoryPath(repoSlug)}/pullrequests/${encodePathSegment(prId)}/comments`,
      { params }
    );
    return response.data;
  }

  async createPullRequestComment(repoSlug: string, prId: number, body: Record<string, any>) {
    let response = await this.api.post(
      `${this.getRepositoryPath(repoSlug)}/pullrequests/${encodePathSegment(prId)}/comments`,
      body
    );
    return response.data;
  }

  async getPullRequestDiff(repoSlug: string, prId: number) {
    let response = await this.api.get(
      `${this.getRepositoryPath(repoSlug)}/pullrequests/${encodePathSegment(prId)}/diff`
    );
    return response.data;
  }

  // ─── Commits ───

  async listCommits(
    repoSlug: string,
    opts?: { branch?: string; page?: number; pageLen?: number }
  ) {
    let params: Record<string, string> = {};
    if (opts?.branch) params.include = opts.branch;
    if (opts?.page) params.page = String(opts.page);
    if (opts?.pageLen) params.pagelen = String(opts.pageLen);

    let response = await this.api.get(`${this.getRepositoryPath(repoSlug)}/commits`, {
      params
    });
    return response.data;
  }

  async getCommit(repoSlug: string, commitHash: string) {
    let response = await this.api.get(
      `${this.getRepositoryPath(repoSlug)}/commit/${encodePathSegment(commitHash)}`
    );
    return response.data;
  }

  async createCommitComment(repoSlug: string, commitHash: string, body: Record<string, any>) {
    let response = await this.api.post(
      `${this.getRepositoryPath(repoSlug)}/commit/${encodePathSegment(commitHash)}/comments`,
      body
    );
    return response.data;
  }

  async listCommitStatuses(
    repoSlug: string,
    commitHash: string,
    opts?: { page?: number; pageLen?: number }
  ) {
    let params: Record<string, string> = {};
    if (opts?.page) params.page = String(opts.page);
    if (opts?.pageLen) params.pagelen = String(opts.pageLen);

    let response = await this.api.get(
      `${this.getRepositoryPath(repoSlug)}/commit/${encodePathSegment(commitHash)}/statuses`,
      { params }
    );
    return response.data;
  }

  async createCommitStatus(repoSlug: string, commitHash: string, body: Record<string, any>) {
    let response = await this.api.post(
      `${this.getRepositoryPath(repoSlug)}/commit/${encodePathSegment(commitHash)}/statuses/build`,
      body
    );
    return response.data;
  }

  // ─── Branches & Tags ───

  async listBranches(
    repoSlug: string,
    opts?: { query?: string; page?: number; pageLen?: number; sort?: string }
  ) {
    let params: Record<string, string> = {};
    if (opts?.query) params.q = opts.query;
    if (opts?.page) params.page = String(opts.page);
    if (opts?.pageLen) params.pagelen = String(opts.pageLen);
    if (opts?.sort) params.sort = opts.sort;

    let response = await this.api.get(`${this.getRepositoryPath(repoSlug)}/refs/branches`, {
      params
    });
    return response.data;
  }

  async createBranch(repoSlug: string, body: Record<string, any>) {
    let response = await this.api.post(
      `${this.getRepositoryPath(repoSlug)}/refs/branches`,
      body
    );
    return response.data;
  }

  async deleteBranch(repoSlug: string, branchName: string) {
    await this.api.delete(
      `${this.getRepositoryPath(repoSlug)}/refs/branches/${encodeMultiSegmentPath(branchName)}`
    );
  }

  async listTags(
    repoSlug: string,
    opts?: { query?: string; page?: number; pageLen?: number; sort?: string }
  ) {
    let params: Record<string, string> = {};
    if (opts?.query) params.q = opts.query;
    if (opts?.page) params.page = String(opts.page);
    if (opts?.pageLen) params.pagelen = String(opts.pageLen);
    if (opts?.sort) params.sort = opts.sort;

    let response = await this.api.get(`${this.getRepositoryPath(repoSlug)}/refs/tags`, {
      params
    });
    return response.data;
  }

  async createTag(repoSlug: string, body: Record<string, any>) {
    let response = await this.api.post(`${this.getRepositoryPath(repoSlug)}/refs/tags`, body);
    return response.data;
  }

  async deleteTag(repoSlug: string, tagName: string) {
    await this.api.delete(
      `${this.getRepositoryPath(repoSlug)}/refs/tags/${encodeMultiSegmentPath(tagName)}`
    );
  }

  // ─── Pipelines ───

  async listPipelines(
    repoSlug: string,
    opts?: { page?: number; pageLen?: number; sort?: string }
  ) {
    let params: Record<string, string> = {};
    if (opts?.page) params.page = String(opts.page);
    if (opts?.pageLen) params.pagelen = String(opts.pageLen);
    if (opts?.sort) params.sort = opts.sort;

    let response = await this.api.get(`${this.getRepositoryPath(repoSlug)}/pipelines`, {
      params
    });
    return response.data;
  }

  async getPipeline(repoSlug: string, pipelineUuid: string) {
    let response = await this.api.get(
      `${this.getRepositoryPath(repoSlug)}/pipelines/${encodePathSegment(pipelineUuid)}`
    );
    return response.data;
  }

  async triggerPipeline(repoSlug: string, body: Record<string, any>) {
    let response = await this.api.post(`${this.getRepositoryPath(repoSlug)}/pipelines`, body);
    return response.data;
  }

  async stopPipeline(repoSlug: string, pipelineUuid: string) {
    let response = await this.api.post(
      `${this.getRepositoryPath(repoSlug)}/pipelines/${encodePathSegment(pipelineUuid)}/stopPipeline`
    );
    return response.data;
  }

  async listPipelineSteps(
    repoSlug: string,
    pipelineUuid: string,
    opts?: { page?: number; pageLen?: number }
  ) {
    let params: Record<string, string> = {};
    if (opts?.page) params.page = String(opts.page);
    if (opts?.pageLen) params.pagelen = String(opts.pageLen);

    let response = await this.api.get(
      `${this.getRepositoryPath(repoSlug)}/pipelines/${encodePathSegment(pipelineUuid)}/steps`,
      { params }
    );
    return response.data;
  }

  async getPipelineStepLog(repoSlug: string, pipelineUuid: string, stepUuid: string) {
    let response = await this.api.get(
      `${this.getRepositoryPath(repoSlug)}/pipelines/${encodePathSegment(pipelineUuid)}/steps/${encodePathSegment(stepUuid)}/log`,
      {
        headers: { Accept: 'application/octet-stream' },
        responseType: 'text'
      }
    );
    return response.data;
  }

  // ─── Pipeline Variables ───

  async listPipelineVariables(repoSlug: string, opts?: { page?: number; pageLen?: number }) {
    let params: Record<string, string> = {};
    if (opts?.page) params.page = String(opts.page);
    if (opts?.pageLen) params.pagelen = String(opts.pageLen);

    let response = await this.api.get(
      `${this.getRepositoryPath(repoSlug)}/pipelines_config/variables`,
      { params }
    );
    return response.data;
  }

  async createPipelineVariable(repoSlug: string, body: Record<string, any>) {
    let response = await this.api.post(
      `${this.getRepositoryPath(repoSlug)}/pipelines_config/variables`,
      body
    );
    return response.data;
  }

  async updatePipelineVariable(
    repoSlug: string,
    variableUuid: string,
    body: Record<string, any>
  ) {
    let response = await this.api.put(
      `${this.getRepositoryPath(repoSlug)}/pipelines_config/variables/${encodePathSegment(variableUuid)}`,
      body
    );
    return response.data;
  }

  async deletePipelineVariable(repoSlug: string, variableUuid: string) {
    await this.api.delete(
      `${this.getRepositoryPath(repoSlug)}/pipelines_config/variables/${encodePathSegment(variableUuid)}`
    );
  }

  // ─── Deployments ───

  async listDeploymentEnvironments(
    repoSlug: string,
    opts?: { page?: number; pageLen?: number }
  ) {
    let params: Record<string, string> = {};
    if (opts?.page) params.page = String(opts.page);
    if (opts?.pageLen) params.pagelen = String(opts.pageLen);

    let response = await this.api.get(`${this.getRepositoryPath(repoSlug)}/environments`, {
      params
    });
    return response.data;
  }

  async getDeploymentEnvironment(repoSlug: string, environmentUuid: string) {
    let response = await this.api.get(
      `${this.getRepositoryPath(repoSlug)}/environments/${encodePathSegment(environmentUuid)}`
    );
    return response.data;
  }

  // ─── Source / File Browsing ───

  async getSource(repoSlug: string, opts: { revision: string; path: string }) {
    let response = await this.api.get(await this.buildSourcePath(repoSlug, opts));
    return response.data;
  }

  async getFileContent(repoSlug: string, opts: { revision: string; path: string }) {
    let response = await this.api.get(await this.buildSourcePath(repoSlug, opts), {
      headers: { Accept: 'application/json' }
    });
    return response.data;
  }

  private getRepositoryPath(repoSlug: string) {
    let workspacePrefix = `${this.params.workspace}/`;
    let normalizedRepoSlug = repoSlug.startsWith(workspacePrefix)
      ? repoSlug.slice(workspacePrefix.length)
      : repoSlug;

    return `/repositories/${encodePathSegment(this.params.workspace)}/${encodePathSegment(normalizedRepoSlug)}`;
  }

  private async buildSourcePath(repoSlug: string, opts: { revision: string; path: string }) {
    let revision = await this.resolveSourceRevision(repoSlug, opts.revision);
    let sourcePath = encodeSourcePath(opts.path);
    let repositoryPath = this.getRepositoryPath(repoSlug);

    // Root source listings require a trailing slash. Non-root paths may be files.
    if (!sourcePath) {
      return `${repositoryPath}/src/${encodePathSegment(revision)}/`;
    }

    return `${repositoryPath}/src/${encodePathSegment(revision)}/${sourcePath}`;
  }

  private async resolveSourceRevision(repoSlug: string, revision: string) {
    // Commit hashes are already valid source revisions. Avoid unrelated ref-list
    // requests, which can fail even when the commit itself is readable.
    if (/^[0-9a-f]{7,40}$/i.test(revision)) {
      return revision;
    }

    let branchHash = await this.findRefCommitHash(repoSlug, 'branches', revision);
    if (branchHash) {
      return branchHash;
    }

    let tagHash = await this.findRefCommitHash(repoSlug, 'tags', revision);
    if (tagHash) {
      return tagHash;
    }

    if (revision.includes('/')) {
      throw bitbucketServiceError(`Revision "${revision}" was not found.`);
    }

    return revision;
  }

  private async findRefCommitHash(
    repoSlug: string,
    refType: 'branches' | 'tags',
    refName: string
  ) {
    let response = await this.api.get<BitbucketRefPage>(
      `${this.getRepositoryPath(repoSlug)}/refs/${refType}`,
      {
        params: {
          q: `name = ${bitbucketStringLiteral(refName)}`,
          pagelen: '2'
        }
      }
    );

    let matchingRef = response.data.values?.find(item => item.name === refName);
    let hash = matchingRef?.target?.hash;
    return typeof hash === 'string' && hash.length > 0 ? hash : undefined;
  }

  // ─── Diff ───

  async getDiff(repoSlug: string, diffSpec: string) {
    let response = await this.api.get(
      `${this.getRepositoryPath(repoSlug)}/diff/${encodeMultiSegmentPath(diffSpec)}`
    );
    return response.data;
  }

  // ─── Webhooks ───

  private webhookPageQuery(path: string, next: string | null) {
    if (!next) return new URLSearchParams({ pagelen: '100' });
    let url = URL.canParse(next) ? new URL(next) : null;
    if (
      url?.origin === 'https://api.bitbucket.org' &&
      !url.username &&
      !url.password &&
      !url.hash
    ) {
      try {
        if (decodeURIComponent(url.pathname) === decodeURIComponent(`/2.0${path}`)) {
          return url.searchParams;
        }
      } catch {
        // Malformed path escapes are not valid pagination links.
      }
    }
    throw bitbucketServiceError('Invalid Bitbucket pagination link.');
  }

  async listWebhookRepositoryPermissions(next: string | null) {
    let path = `/user/workspaces/${encodePathSegment(this.params.workspace)}/permissions/repositories`;
    let params = this.webhookPageQuery(path, next);
    if (!next) params.set('q', 'permission="admin"');
    let response = await this.api.get(path, { params });
    return response.data as unknown;
  }

  async listRepositoryWebhookPage(repoUuid: string, next: string | null) {
    let path = `${this.getRepositoryPath(repoUuid)}/hooks`;
    let response = await this.api.get(path, { params: this.webhookPageQuery(path, next) });
    return response.data as unknown;
  }

  async listWebhooks(repoSlug: string, opts?: { page?: number; pageLen?: number }) {
    let params: Record<string, string> = {};
    if (opts?.page) params.page = String(opts.page);
    if (opts?.pageLen) params.pagelen = String(opts.pageLen);

    let response = await this.api.get(`${this.getRepositoryPath(repoSlug)}/hooks`, { params });
    return response.data;
  }

  async createWebhook(repoSlug: string, body: Record<string, any>) {
    let response = await this.api.post(`${this.getRepositoryPath(repoSlug)}/hooks`, body);
    return response.data;
  }

  async createRepositoryWebhook(repoUuid: string, body: Record<string, unknown>) {
    let response = await this.api.post(`${this.getRepositoryPath(repoUuid)}/hooks`, body);
    return {
      data: response.data as unknown,
      location: getResponseHeaderValue(response.headers, 'location')
    };
  }

  async getWebhook(repoSlug: string, webhookUuid: string) {
    let response = await this.api.get(
      `${this.getRepositoryPath(repoSlug)}/hooks/${encodePathSegment(webhookUuid)}`
    );
    return response.data;
  }

  async updateWebhook(repoSlug: string, webhookUuid: string, body: Record<string, any>) {
    let response = await this.api.put(
      `${this.getRepositoryPath(repoSlug)}/hooks/${encodePathSegment(webhookUuid)}`,
      body
    );
    return response.data;
  }

  async deleteWebhook(repoSlug: string, webhookUuid: string) {
    await this.api.delete(
      `${this.getRepositoryPath(repoSlug)}/hooks/${encodePathSegment(webhookUuid)}`
    );
  }

  // ─── Workspace Webhooks ───

  async listWorkspaceWebhooks(opts?: { page?: number; pageLen?: number }) {
    let params: Record<string, string> = {};
    if (opts?.page) params.page = String(opts.page);
    if (opts?.pageLen) params.pagelen = String(opts.pageLen);

    let response = await this.api.get(
      `/workspaces/${encodePathSegment(this.params.workspace)}/hooks`,
      {
        params
      }
    );
    return response.data;
  }

  async createWorkspaceWebhook(body: Record<string, any>) {
    let response = await this.api.post(
      `/workspaces/${encodePathSegment(this.params.workspace)}/hooks`,
      body
    );
    return response.data;
  }

  async deleteWorkspaceWebhook(webhookUuid: string) {
    await this.api.delete(
      `/workspaces/${encodePathSegment(this.params.workspace)}/hooks/${encodePathSegment(webhookUuid)}`
    );
  }

  // ─── Workspace Members ───

  async listWorkspaceMembers(opts?: { page?: number; pageLen?: number }) {
    let params: Record<string, string> = {};
    if (opts?.page) params.page = String(opts.page);
    if (opts?.pageLen) params.pagelen = String(opts.pageLen);

    let response = await this.api.get(
      `/workspaces/${encodePathSegment(this.params.workspace)}/members`,
      {
        params
      }
    );
    return response.data;
  }

  // ─── Projects ───

  async listProjects(opts?: { page?: number; pageLen?: number }) {
    let params: Record<string, string> = {};
    if (opts?.page) params.page = String(opts.page);
    if (opts?.pageLen) params.pagelen = String(opts.pageLen);

    let response = await this.api.get(
      `/workspaces/${encodePathSegment(this.params.workspace)}/projects`,
      {
        params
      }
    );
    return response.data;
  }

  async getProject(projectKey: string) {
    let response = await this.api.get(
      `/workspaces/${encodePathSegment(this.params.workspace)}/projects/${encodePathSegment(projectKey)}`
    );
    return response.data;
  }

  async createProject(body: Record<string, any>) {
    // Trailing slash matches Bitbucket docs; some workspaces return 400 without it.
    let response = await this.api.post(
      `/workspaces/${encodePathSegment(this.params.workspace)}/projects/`,
      body
    );
    return response.data;
  }

  async updateProject(projectKey: string, body: Record<string, any>) {
    let response = await this.api.put(
      `/workspaces/${encodePathSegment(this.params.workspace)}/projects/${encodePathSegment(projectKey)}`,
      body
    );
    return response.data;
  }

  async deleteProject(projectKey: string) {
    await this.api.delete(
      `/workspaces/${encodePathSegment(this.params.workspace)}/projects/${encodePathSegment(projectKey)}`
    );
  }

  // ─── Code Search ───

  async searchCode(body: {
    query: { search_term: string; filters?: Record<string, unknown> };
    config?: { max_results?: number };
    request_id?: string;
    pagination?: { next_cursor: string };
  }) {
    let response = await this.api.post(
      `/workspaces/${encodePathSegment(this.params.workspace)}/codesearch`,
      body
    );
    return response.data;
  }

  // ─── User ───

  async getCurrentUser() {
    let response = await this.api.get('/user');
    return response.data;
  }

  // ─── Default Reviewers ───

  async listDefaultReviewers(repoSlug: string, opts?: { page?: number; pageLen?: number }) {
    let params: Record<string, string> = {};
    if (opts?.page) params.page = String(opts.page);
    if (opts?.pageLen) params.pagelen = String(opts.pageLen);

    let response = await this.api.get(
      `${this.getRepositoryPath(repoSlug)}/default-reviewers`,
      { params }
    );
    return response.data;
  }

  async listEffectiveDefaultReviewers(
    repoSlug: string,
    opts?: { page?: number; pageLen?: number }
  ) {
    let params: Record<string, string> = {};
    if (opts?.page) params.page = String(opts.page);
    if (opts?.pageLen) params.pagelen = String(opts.pageLen);

    let response = await this.api.get(
      `${this.getRepositoryPath(repoSlug)}/effective-default-reviewers`,
      { params }
    );
    return response.data;
  }

  async getDefaultReviewer(repoSlug: string, userSlug: string) {
    let response = await this.api.get(
      `${this.getRepositoryPath(repoSlug)}/default-reviewers/${encodePathSegment(userSlug)}`
    );
    return response.data;
  }

  async addDefaultReviewer(repoSlug: string, userSlug: string) {
    let response = await this.api.put(
      `${this.getRepositoryPath(repoSlug)}/default-reviewers/${encodePathSegment(userSlug)}`
    );
    return response.data;
  }

  async removeDefaultReviewer(repoSlug: string, userSlug: string) {
    await this.api.delete(
      `${this.getRepositoryPath(repoSlug)}/default-reviewers/${encodePathSegment(userSlug)}`
    );
  }

  // ─── Branch Restrictions ───

  async listBranchRestrictions(
    repoSlug: string,
    opts?: { kind?: string; pattern?: string; page?: number; pageLen?: number }
  ) {
    let params: Record<string, string> = {};
    if (opts?.kind) params.kind = opts.kind;
    if (opts?.pattern) params.pattern = opts.pattern;
    if (opts?.page) params.page = String(opts.page);
    if (opts?.pageLen) params.pagelen = String(opts.pageLen);

    let response = await this.api.get(
      `${this.getRepositoryPath(repoSlug)}/branch-restrictions`,
      { params }
    );
    return response.data;
  }

  async getBranchRestriction(repoSlug: string, restrictionId: string | number) {
    let response = await this.api.get(
      `${this.getRepositoryPath(repoSlug)}/branch-restrictions/${encodePathSegment(restrictionId)}`
    );
    return response.data;
  }

  async createBranchRestriction(repoSlug: string, body: Record<string, any>) {
    let response = await this.api.post(
      `${this.getRepositoryPath(repoSlug)}/branch-restrictions`,
      body
    );
    return response.data;
  }

  async updateBranchRestriction(
    repoSlug: string,
    restrictionId: string | number,
    body: Record<string, any>
  ) {
    let response = await this.api.put(
      `${this.getRepositoryPath(repoSlug)}/branch-restrictions/${encodePathSegment(restrictionId)}`,
      body
    );
    return response.data;
  }

  async deleteBranchRestriction(repoSlug: string, restrictionId: string | number) {
    await this.api.delete(
      `${this.getRepositoryPath(repoSlug)}/branch-restrictions/${encodePathSegment(restrictionId)}`
    );
  }
}
