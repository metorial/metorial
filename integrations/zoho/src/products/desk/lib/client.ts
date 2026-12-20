import { createApiServiceError, createAxios } from 'slates';
import { safeSegment } from '../../../lib/safe-segment';

export let ZOHO_DESK_API_ORIGINS = {
  us: 'https://desk.zoho.com',
  eu: 'https://desk.zoho.eu',
  in: 'https://desk.zoho.in',
  au: 'https://desk.zoho.com.au',
  jp: 'https://desk.zoho.jp',
  ca: 'https://desk.zohocloud.ca',
  sa: 'https://desk.zoho.sa',
  uk: 'https://desk.zoho.uk'
} as const;

let zohoDeskApiOriginSet = new Set<string>(Object.values(ZOHO_DESK_API_ORIGINS));

export interface ClientConfig {
  token: string;
  orgId: string;
  apiDomain: string;
}

let requireZohoDeskClientConfig = (config: ClientConfig) => {
  if (typeof config?.token !== 'string' || !config.token) {
    throw createApiServiceError(
      'Zoho Desk authentication state is missing an access token. Reconnect the account.'
    );
  }
  if (typeof config.apiDomain !== 'string' || !zohoDeskApiOriginSet.has(config.apiDomain)) {
    throw createApiServiceError(
      'Zoho Desk authentication state has an invalid API domain. Reconnect the account.'
    );
  }

  return config;
};

export interface PaginationParams {
  from?: number;
  limit?: number;
}

export class Client {
  private http: ReturnType<typeof createAxios>;

  constructor(config: ClientConfig) {
    let auth = requireZohoDeskClientConfig(config);

    this.http = createAxios({
      baseURL: `${auth.apiDomain}/api/v1`,
      allowAbsoluteUrls: false,
      headers: {
        Authorization: `Zoho-oauthtoken ${auth.token}`,
        orgId: auth.orgId
      }
    });
  }

  async listOrganizations() {
    let response = await this.http.get('/organizations');
    return response.data;
  }

  // ---- Tickets ----

  async listTickets(
    params?: PaginationParams & {
      departmentId?: string;
      assignee?: string;
      status?: string;
      sortBy?: string;
      sortOrder?: string;
      include?: string;
    }
  ) {
    let { sortOrder, sortBy, departmentId, ...query } = params || {};
    let response = await this.http.get('/tickets', {
      params: {
        ...query,
        departmentIds: departmentId,
        sortBy: sortBy
          ? `${sortOrder === 'desc' ? '-' : ''}${sortBy.replace(/^-/, '')}`
          : undefined
      }
    });
    return response.data;
  }

  async getTicket(ticketId: string, params?: { include?: string }) {
    let response = await this.http.get(`/tickets/${safeSegment(ticketId)}`, { params });
    return response.data;
  }

  async createTicket(data: Record<string, any>) {
    let response = await this.http.post('/tickets', data);
    return response.data;
  }

  async updateTicket(ticketId: string, data: Record<string, any>) {
    let response = await this.http.patch(`/tickets/${safeSegment(ticketId)}`, data);
    return response.data;
  }

  async deleteTicket(ticketId: string) {
    await this.http.post('/tickets/moveToTrash', { ticketIds: [ticketId] });
  }

  async moveTicket(ticketId: string, departmentId: string) {
    let response = await this.http.post(`/tickets/${safeSegment(ticketId)}/move`, {
      departmentId
    });
    return response.data;
  }

  async mergeTickets(ticketId: string, mergeTicketIds: string[]) {
    let response = await this.http.post(`/tickets/${safeSegment(ticketId)}/merge`, {
      ids: mergeTicketIds
    });
    return response.data;
  }

  // ---- Ticket Threads ----

  async listTicketThreads(ticketId: string, params?: PaginationParams) {
    let response = await this.http.get(`/tickets/${safeSegment(ticketId)}/threads`, {
      params
    });
    return response.data;
  }

  async getTicketThread(ticketId: string, threadId: string) {
    let response = await this.http.get(
      `/tickets/${safeSegment(ticketId)}/threads/${safeSegment(threadId)}`
    );
    return response.data;
  }

  async addTicketThread(ticketId: string, data: Record<string, any>) {
    let response = await this.http.post(`/tickets/${safeSegment(ticketId)}/sendReply`, data);
    return response.data;
  }

  // ---- Ticket Comments ----

  async listTicketComments(ticketId: string, params?: PaginationParams) {
    let response = await this.http.get(`/tickets/${safeSegment(ticketId)}/comments`, {
      params
    });
    return response.data;
  }

  async addTicketComment(ticketId: string, data: Record<string, any>) {
    let response = await this.http.post(`/tickets/${safeSegment(ticketId)}/comments`, data);
    return response.data;
  }

  // ---- Ticket Tags ----

  async addTicketTags(ticketId: string, tags: string[]) {
    let response = await this.http.post(`/tickets/${safeSegment(ticketId)}/tags`, { tags });
    return response.data;
  }

  async removeTicketTag(ticketId: string, tag: string) {
    await this.http.delete(`/tickets/${safeSegment(ticketId)}/tags`, { params: { tag } });
  }

  // ---- Contacts ----

  async listContacts(params?: PaginationParams & { sortBy?: string; sortOrder?: string }) {
    let response = await this.http.get('/contacts', { params });
    return response.data;
  }

  async getContact(contactId: string) {
    let response = await this.http.get(`/contacts/${safeSegment(contactId)}`);
    return response.data;
  }

  async createContact(data: Record<string, any>) {
    let response = await this.http.post('/contacts', data);
    return response.data;
  }

  async updateContact(contactId: string, data: Record<string, any>) {
    let response = await this.http.patch(`/contacts/${safeSegment(contactId)}`, data);
    return response.data;
  }

  async deleteContact(contactId: string) {
    await this.http.post('/contacts/moveToTrash', { contactIds: [contactId] });
  }

  // ---- Accounts ----

  async listAccounts(params?: PaginationParams & { sortBy?: string; sortOrder?: string }) {
    let response = await this.http.get('/accounts', { params });
    return response.data;
  }

  async getAccount(accountId: string) {
    let response = await this.http.get(`/accounts/${safeSegment(accountId)}`);
    return response.data;
  }

  async createAccount(data: Record<string, any>) {
    let response = await this.http.post('/accounts', data);
    return response.data;
  }

  async updateAccount(accountId: string, data: Record<string, any>) {
    let response = await this.http.patch(`/accounts/${safeSegment(accountId)}`, data);
    return response.data;
  }

  async deleteAccount(accountId: string) {
    await this.http.post('/accounts/moveToTrash', { accountIds: [accountId] });
  }

  // ---- Agents ----

  async listAgents(params?: PaginationParams & { departmentId?: string; status?: string }) {
    let response = await this.http.get('/agents', { params });
    return response.data;
  }

  async getAgent(agentId: string) {
    let response = await this.http.get(`/agents/${safeSegment(agentId)}`);
    return response.data;
  }

  // ---- Departments ----

  async listDepartments(params?: PaginationParams) {
    let response = await this.http.get('/departments', { params });
    return response.data;
  }

  async getDepartment(departmentId: string) {
    let response = await this.http.get(`/departments/${safeSegment(departmentId)}`);
    return response.data;
  }

  async createDepartment(data: Record<string, any>) {
    let response = await this.http.post('/departments', data);
    return response.data;
  }

  async updateDepartment(departmentId: string, data: Record<string, any>) {
    let response = await this.http.patch(`/departments/${safeSegment(departmentId)}`, data);
    return response.data;
  }

  // ---- Tasks ----

  async listTasks(params?: PaginationParams & { departmentId?: string; status?: string }) {
    let response = await this.http.get('/tasks', { params });
    return response.data;
  }

  async getTask(taskId: string) {
    let response = await this.http.get(`/tasks/${safeSegment(taskId)}`);
    return response.data;
  }

  async createTask(data: Record<string, any>) {
    let response = await this.http.post('/tasks', data);
    return response.data;
  }

  async updateTask(taskId: string, data: Record<string, any>) {
    let response = await this.http.patch(`/tasks/${safeSegment(taskId)}`, data);
    return response.data;
  }

  async deleteTask(taskId: string) {
    await this.http.post('/tasks/moveToTrash', { entityIds: [taskId] });
  }

  // ---- Time Entries ----

  async listTimeEntries(ticketId: string, params?: PaginationParams) {
    let response = await this.http.get(`/tickets/${safeSegment(ticketId)}/timeEntry`, {
      params
    });
    return response.data;
  }

  async getTimeEntry(ticketId: string, timeEntryId: string) {
    let response = await this.http.get(
      `/tickets/${safeSegment(ticketId)}/timeEntry/${safeSegment(timeEntryId)}`
    );
    return response.data;
  }

  async createTimeEntry(ticketId: string, data: Record<string, any>) {
    let response = await this.http.post(`/tickets/${safeSegment(ticketId)}/timeEntry`, data);
    return response.data;
  }

  async updateTimeEntry(ticketId: string, timeEntryId: string, data: Record<string, any>) {
    let response = await this.http.patch(
      `/tickets/${safeSegment(ticketId)}/timeEntry/${safeSegment(timeEntryId)}`,
      data
    );
    return response.data;
  }

  async deleteTimeEntry(ticketId: string, timeEntryId: string) {
    await this.http.delete(
      `/tickets/${safeSegment(ticketId)}/timeEntry/${safeSegment(timeEntryId)}`
    );
  }

  // ---- Knowledge Base Articles ----

  async listArticles(categoryId: string, params?: PaginationParams & { status?: string }) {
    let response = await this.http.get('/articles', { params: { ...params, categoryId } });
    return response.data;
  }

  async getArticle(articleId: string) {
    let response = await this.http.get(`/articles/${safeSegment(articleId)}`);
    return response.data;
  }

  async createArticle(categoryId: string, data: Record<string, any>) {
    let response = await this.http.post('/articles', { ...data, categoryId });
    return response.data;
  }

  async updateArticle(articleId: string, data: Record<string, any>) {
    let response = await this.http.patch(`/articles/${safeSegment(articleId)}`, data);
    return response.data;
  }

  async deleteArticle(articleId: string) {
    await this.http.post('/articles/moveToTrash', { ids: [articleId] });
  }

  // ---- KB Categories ----

  async listKBCategories(params?: PaginationParams) {
    let response = await this.http.get('/kbRootCategories', { params });
    return response.data;
  }

  async listKBSections(rootCategoryId: string, params?: PaginationParams) {
    return (
      await this.http.get(`/kbRootCategories/${safeSegment(rootCategoryId)}/sections`, {
        params
      })
    ).data;
  }

  async getKBCategory(categoryId: string) {
    let response = await this.http.get(`/kbRootCategories/${safeSegment(categoryId)}`);
    return response.data;
  }

  // ---- Search ----

  async searchTickets(params: {
    searchStr?: string;
    status?: string;
    assignee?: string;
    departmentId?: string;
    channel?: string;
    priority?: string;
    from?: number;
    limit?: number;
    sortBy?: string;
  }) {
    let response = await this.http.get('/tickets/search', { params });
    return response.data;
  }

  async searchContacts(params: {
    searchStr?: string;
    from?: number;
    limit?: number;
    sortBy?: string;
  }) {
    let response = await this.http.get('/contacts/search', { params });
    return response.data;
  }

  async searchAccounts(params: {
    searchStr?: string;
    from?: number;
    limit?: number;
    sortBy?: string;
  }) {
    let response = await this.http.get('/accounts/search', { params });
    return response.data;
  }

  // ---- Calls ----

  async listCalls(params?: PaginationParams & { departmentId?: string }) {
    let response = await this.http.get('/calls', { params });
    return response.data;
  }

  async getCall(callId: string) {
    let response = await this.http.get(`/calls/${safeSegment(callId)}`);
    return response.data;
  }

  async createCall(data: Record<string, any>) {
    let response = await this.http.post('/calls', data);
    return response.data;
  }

  async updateCall(callId: string, data: Record<string, any>) {
    let response = await this.http.patch(`/calls/${safeSegment(callId)}`, data);
    return response.data;
  }

  async deleteCall(callId: string) {
    await this.http.delete(`/calls/${safeSegment(callId)}`);
  }

  // ---- Products ----

  async listProducts(params?: PaginationParams) {
    let response = await this.http.get('/products', { params });
    return response.data;
  }

  async getProduct(productId: string) {
    let response = await this.http.get(`/products/${safeSegment(productId)}`);
    return response.data;
  }
}
