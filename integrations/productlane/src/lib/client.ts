import { buildApiServiceError, createApiServiceError, createAuthenticatedAxios } from 'slates';

const BASE_URL = 'https://productlane.com/api/v2';
const MAX_PAGES = 50;

export type Page<T = any> = {
  data: T[];
  page: { cursor: string | null; has_more: boolean; limit: number };
};

export const newKeyHint =
  'Productlane removed API v1 and its keys. Create a new API key (it starts with pl_v2_) under Settings → Integrations → API and reconnect.';

// Encoding leaves "." and ".." intact, and an empty ID would address the whole collection.
const segment = (id: string) => {
  if (id === '' || id === '.' || id === '..') {
    throw createApiServiceError(`"${id}" is not a valid Productlane record ID.`);
  }
  return encodeURIComponent(id);
};

export class Client {
  private axios;

  constructor(config: { token: string }) {
    this.axios = createAuthenticatedAxios({
      baseURL: BASE_URL,
      allowAbsoluteUrls: false,
      authHeader: { value: `Bearer ${config.token}` },
      errorAdapter: error =>
        buildApiServiceError(error, {
          providerLabel: 'Productlane',
          reason: 'productlane_api_error',
          nestedKeys: ['error', 'details'],
          extractResponse: (e, helpers) => helpers.getResponseWithBody(e),
          extractUpstreamCode: (_e, response) => (response?.data as any)?.error?.code,
          extractMessage: (e, helpers) => {
            const code = (helpers.getResponseWithBody(e)?.data as any)?.error?.code;
            return code === 'unsupported_key_version' ? newKeyHint : undefined;
          }
        })
    });
  }

  private async get<T = any>(path: string, params?: Record<string, unknown>): Promise<T> {
    return (await this.axios.get(path, { params })).data;
  }

  private async post<T = any>(path: string, body: unknown): Promise<T> {
    return (await this.axios.post(path, body)).data;
  }

  private async patch<T = any>(path: string, body: unknown): Promise<T> {
    return (await this.axios.patch(path, body)).data;
  }

  private async remove<T = any>(path: string): Promise<T> {
    return (await this.axios.delete(path)).data;
  }

  private async listAll<T = any>(path: string, params: Record<string, unknown>) {
    const rows: T[] = [];
    let cursor: string | undefined;
    for (let i = 0; i < MAX_PAGES; i++) {
      const result = await this.get<Page<T>>(path, { ...params, limit: 200, cursor });
      rows.push(...result.data);
      if (!result.page.has_more || !result.page.cursor) return rows;
      cursor = result.page.cursor;
    }
    throw createApiServiceError('Productlane returned too many records to list at once.');
  }

  // The API key determines the workspace; a different requested ID is rejected.
  async workspaceId(requested?: string): Promise<string> {
    const me = await this.get<{ workspace_id: string }>('/me');
    if (requested && requested !== me.workspace_id) {
      throw createApiServiceError(
        `The API key belongs to workspace ${me.workspace_id}, not ${requested}. Omit workspaceId or connect a key from that workspace.`
      );
    }
    return me.workspace_id;
  }

  // ── Companies ──

  listCompanies(params: Record<string, unknown>) {
    return this.get<Page>('/companies', params);
  }

  getCompany(id: string) {
    return this.get(`/companies/${segment(id)}`);
  }

  createCompany(data: Record<string, unknown>) {
    return this.post('/companies', data);
  }

  updateCompany(id: string, data: Record<string, unknown>) {
    return this.patch(`/companies/${segment(id)}`, data);
  }

  deleteCompany(id: string) {
    return this.remove(`/companies/${segment(id)}`);
  }

  // ── Contacts ──

  listContacts(params: Record<string, unknown>) {
    return this.get<Page>('/contacts', params);
  }

  getContact(id: string) {
    return this.get(`/contacts/${segment(id)}`);
  }

  createContact(data: Record<string, unknown>) {
    return this.post('/contacts', data);
  }

  updateContact(id: string, data: Record<string, unknown>) {
    return this.patch(`/contacts/${segment(id)}`, data);
  }

  deleteContact(id: string) {
    return this.remove(`/contacts/${segment(id)}`);
  }

  // ── Threads ──

  listThreads(params: Record<string, unknown>) {
    return this.get<Page>('/threads', params);
  }

  getThread(id: string, includeConversation?: boolean) {
    return this.get(
      `/threads/${segment(id)}`,
      includeConversation ? { expand: 'messages,comments' } : undefined
    );
  }

  createThread(data: Record<string, unknown>) {
    return this.post('/threads', data);
  }

  updateThread(id: string, data: Record<string, unknown>) {
    return this.patch(`/threads/${segment(id)}`, data);
  }

  sendThreadMessage(id: string, data: Record<string, unknown>) {
    return this.post(`/threads/${segment(id)}/messages`, data);
  }

  // ── Roadmap ──

  listProjects() {
    return this.listAll('/projects', { visibility: 'visible' });
  }

  getProject(id: string) {
    return this.get(`/projects/${segment(id)}`);
  }

  listIssues() {
    return this.listAll('/issues', { visibility: 'visible' });
  }

  // ── Changelogs ──

  listChangelogs(params: Record<string, unknown>) {
    return this.get<Page>('/changelogs', params);
  }

  getChangelog(id: string) {
    return this.get(`/changelogs/${segment(id)}`);
  }

  createChangelog(data: Record<string, unknown>) {
    return this.post('/changelogs', data);
  }

  updateChangelog(id: string, data: Record<string, unknown>) {
    return this.patch(`/changelogs/${segment(id)}`, data);
  }

  deleteChangelog(id: string) {
    return this.remove(`/changelogs/${segment(id)}`);
  }

  // ── Workspace ──

  getWorkspaceSettings() {
    return this.get('/settings/workspace');
  }

  listMembers() {
    return this.listAll('/members', {});
  }
}
