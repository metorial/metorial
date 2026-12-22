import { buildApiServiceError, createApiServiceError, createAuthenticatedAxios } from 'slates';

let safeSegment = (value: string | number) => {
  let segment = String(value);
  if (!segment || segment === '.' || segment === '..' || /[/\\]/.test(segment)) {
    throw createApiServiceError('Invalid identifier supplied for Teamwork request path.', {
      reason: 'teamwork_invalid_path_segment'
    });
  }
  return encodeURIComponent(segment);
};

let TEAMWORK_HOST_PATTERN =
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\.(?:teamwork\.com|teamworkpm\.net)$/;

export let normalizeTeamworkApiEndpoint = (raw: string) => {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw createApiServiceError('Teamwork API endpoint is not a valid URL.');
  }
  if (
    parsed.protocol !== 'https:' ||
    parsed.username ||
    parsed.password ||
    parsed.port ||
    parsed.search ||
    parsed.hash ||
    (parsed.pathname !== '/' && parsed.pathname !== '') ||
    !TEAMWORK_HOST_PATTERN.test(parsed.hostname)
  ) {
    throw createApiServiceError(
      'Teamwork API endpoint must be an https URL on teamwork.com or teamworkpm.net.'
    );
  }
  return parsed.origin;
};

export class TeamworkClient {
  private axios;

  constructor(config: {
    token: string;
    siteName?: string;
    region?: string;
    apiEndpoint?: string;
    authType?: 'oauth' | 'api_key';
  }) {
    let baseURL: string;
    if (config.apiEndpoint) {
      baseURL = normalizeTeamworkApiEndpoint(config.apiEndpoint);
    } else {
      let siteName = typeof config.siteName === 'string' ? config.siteName.trim() : '';
      if (!siteName) {
        throw createApiServiceError('Reconnect Teamwork with your site name to continue.');
      }
      if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(siteName)) {
        throw createApiServiceError('Teamwork site name is invalid.');
      }
      let domain = config.region === 'eu' ? 'eu.teamwork.com' : 'teamwork.com';
      baseURL = `https://${siteName}.${domain}`;
    }

    let isApiKey = config.authType ? config.authType === 'api_key' : !config.apiEndpoint;
    let authHeader = isApiKey
      ? `Basic ${btoa(`${config.token}:x`)}`
      : `Bearer ${config.token}`;

    this.axios = createAuthenticatedAxios({
      baseURL,
      allowAbsoluteUrls: false,
      authHeader: { value: authHeader },
      errorAdapter: error =>
        buildApiServiceError(error, {
          providerLabel: 'Teamwork',
          reason: 'teamwork_api_error'
        })
    });
  }

  // ── Projects ──────────────────────────────────────────────

  async listProjects(params?: {
    status?: string;
    page?: number;
    pageSize?: number;
    searchTerm?: string;
    orderBy?: string;
    companyId?: string;
    categoryId?: string;
    includeCounts?: boolean;
  }) {
    let queryParams: Record<string, string> = {};
    if (params?.status) queryParams.status = params.status;
    if (params?.page) queryParams.page = String(params.page);
    if (params?.pageSize) queryParams.pageSize = String(params.pageSize);
    if (params?.searchTerm) queryParams.searchTerm = params.searchTerm;
    if (params?.orderBy) queryParams.orderby = params.orderBy;
    if (params?.companyId) queryParams.companyId = params.companyId;
    if (params?.categoryId) queryParams.catId = params.categoryId;
    if (params?.includeCounts) queryParams.includeCounts = 'true';

    let response = await this.axios.get('/projects.json', { params: queryParams });
    return response.data;
  }

  async getProject(projectId: string) {
    let response = await this.axios.get(`/projects/${safeSegment(projectId)}.json`);
    return response.data;
  }

  async createProject(data: {
    name: string;
    description?: string;
    companyId?: string;
    categoryId?: string;
    startDate?: string;
    endDate?: string;
    status?: string;
    tags?: string;
  }) {
    let response = await this.axios.post('/projects.json', {
      project: {
        name: data.name,
        description: data.description,
        companyId: data.companyId,
        'category-id': data.categoryId,
        'start-date': data.startDate,
        'end-date': data.endDate,
        status: data.status,
        tags: data.tags
      }
    });
    return response.data;
  }

  async updateProject(
    projectId: string,
    data: {
      name?: string;
      description?: string;
      companyId?: string;
      categoryId?: string;
      startDate?: string;
      endDate?: string;
      status?: string;
      tags?: string;
    }
  ) {
    let response = await this.axios.put(`/projects/${safeSegment(projectId)}.json`, {
      project: {
        name: data.name,
        description: data.description,
        companyId: data.companyId,
        'category-id': data.categoryId,
        'start-date': data.startDate,
        'end-date': data.endDate,
        status: data.status,
        tags: data.tags
      }
    });
    return response.data;
  }

  async deleteProject(projectId: string) {
    let response = await this.axios.delete(`/projects/${safeSegment(projectId)}.json`);
    return response.data;
  }

  // ── Task Lists ────────────────────────────────────────────

  async getTaskLists(projectId: string, params?: { page?: number; pageSize?: number }) {
    let queryParams: Record<string, string> = {};
    if (params?.page) queryParams.page = String(params.page);
    if (params?.pageSize) queryParams.pageSize = String(params.pageSize);

    let response = await this.axios.get(`/projects/${safeSegment(projectId)}/tasklists.json`, {
      params: queryParams
    });
    return response.data;
  }

  async createTaskList(projectId: string, data: { name: string; description?: string }) {
    let response = await this.axios.post(
      `/projects/${safeSegment(projectId)}/tasklists.json`,
      {
        'todo-list': {
          name: data.name,
          description: data.description
        }
      }
    );
    return response.data;
  }

  // ── Tasks ─────────────────────────────────────────────────

  async listTasks(params?: {
    projectId?: string;
    taskListId?: string;
    page?: number;
    pageSize?: number;
    filter?: string;
    responsiblePartyIds?: string;
    startDate?: string;
    endDate?: string;
    includeCompleted?: boolean;
    tagIds?: string;
    searchTerm?: string;
    sort?: string;
    orderMode?: string;
    priority?: string;
    updatedAfterDate?: string;
  }) {
    let queryParams: Record<string, string> = {};
    if (params?.page) queryParams.page = String(params.page);
    if (params?.pageSize) queryParams.pageSize = String(params.pageSize);
    if (params?.filter) queryParams.filter = params.filter;
    if (params?.responsiblePartyIds)
      queryParams['responsible-party-ids'] = params.responsiblePartyIds;
    if (params?.startDate) queryParams.startDate = params.startDate;
    if (params?.endDate) queryParams.endDate = params.endDate;
    if (params?.includeCompleted !== undefined)
      queryParams.includeCompletedTasks = String(params.includeCompleted);
    if (params?.tagIds) queryParams['tag-ids'] = params.tagIds;
    if (params?.searchTerm) queryParams.searchTerm = params.searchTerm;
    if (params?.sort) queryParams.sort = params.sort;
    if (params?.orderMode) queryParams.orderMode = params.orderMode;
    if (params?.priority) queryParams.priority = params.priority;
    if (params?.updatedAfterDate) queryParams.updatedAfterDate = params.updatedAfterDate;

    let path: string;
    if (params?.taskListId) {
      path = `/tasklists/${safeSegment(params.taskListId)}/tasks.json`;
    } else if (params?.projectId) {
      path = `/projects/${safeSegment(params.projectId)}/tasks.json`;
    } else {
      path = '/tasks.json';
    }

    let response = await this.axios.get(path, { params: queryParams });
    return response.data;
  }

  async getTask(taskId: string) {
    let response = await this.axios.get(`/tasks/${safeSegment(taskId)}.json`);
    return response.data;
  }

  async createTask(
    taskListId: string,
    data: {
      content: string;
      description?: string;
      'responsible-party-id'?: string;
      'start-date'?: string;
      'due-date'?: string;
      priority?: string;
      'estimated-minutes'?: number;
      tags?: string;
      parentTaskId?: string;
    }
  ) {
    let response = await this.axios.post(`/tasklists/${safeSegment(taskListId)}/tasks.json`, {
      'todo-item': data
    });
    return response.data;
  }

  async updateTask(
    taskId: string,
    data: {
      content?: string;
      description?: string;
      'responsible-party-id'?: string;
      'start-date'?: string;
      'due-date'?: string;
      priority?: string;
      'estimated-minutes'?: number;
      tags?: string;
      parentTaskId?: string;
    }
  ) {
    let response = await this.axios.put(`/tasks/${safeSegment(taskId)}.json`, {
      'todo-item': data
    });
    return response.data;
  }

  async deleteTask(taskId: string) {
    let response = await this.axios.delete(`/tasks/${safeSegment(taskId)}.json`);
    return response.data;
  }

  async completeTask(taskId: string) {
    let response = await this.axios.put(`/tasks/${safeSegment(taskId)}/complete.json`);
    return response.data;
  }

  async reopenTask(taskId: string) {
    let response = await this.axios.put(`/tasks/${safeSegment(taskId)}/uncomplete.json`);
    return response.data;
  }

  // ── Time Tracking ─────────────────────────────────────────

  async listTimeEntries(params?: {
    projectId?: string;
    taskId?: string;
    page?: number;
    pageSize?: number;
    fromDate?: string;
    toDate?: string;
    userId?: string;
  }) {
    let queryParams: Record<string, string> = {};
    if (params?.page) queryParams.page = String(params.page);
    if (params?.pageSize) queryParams.pageSize = String(params.pageSize);
    if (params?.fromDate) queryParams.fromdate = params.fromDate;
    if (params?.toDate) queryParams.todate = params.toDate;
    if (params?.userId) queryParams.userId = params.userId;

    let path: string;
    if (params?.taskId) {
      path = `/tasks/${safeSegment(params.taskId)}/time_entries.json`;
    } else if (params?.projectId) {
      path = `/projects/${safeSegment(params.projectId)}/time_entries.json`;
    } else {
      path = '/time_entries.json';
    }

    let response = await this.axios.get(path, { params: queryParams });
    return response.data;
  }

  async createTimeEntry(params: {
    projectId?: string;
    taskId?: string;
    description?: string;
    personId: string;
    date: string;
    time?: string;
    hours: number;
    minutes: number;
    isBillable?: boolean;
    tags?: string;
  }) {
    let path: string;
    if (params.taskId) {
      path = `/tasks/${safeSegment(params.taskId)}/time_entries.json`;
    } else if (params.projectId) {
      path = `/projects/${safeSegment(params.projectId)}/time_entries.json`;
    } else {
      throw createApiServiceError(
        'Either projectId or taskId is required to create a time entry'
      );
    }

    let response = await this.axios.post(path, {
      'time-entry': {
        description: params.description,
        'person-id': params.personId,
        date: params.date,
        time: params.time ?? '00:00',
        hours: String(params.hours),
        minutes: String(params.minutes),
        isbillable: params.isBillable ? '1' : '0',
        tags: params.tags
      }
    });
    return response.data;
  }

  async updateTimeEntry(
    timeEntryId: string,
    data: {
      description?: string;
      date?: string;
      time?: string;
      hours?: number;
      minutes?: number;
      isBillable?: boolean;
      tags?: string;
    }
  ) {
    let entry: Record<string, any> = {};
    if (data.description !== undefined) entry.description = data.description;
    if (data.date !== undefined) entry.date = data.date;
    if (data.time !== undefined) entry.time = data.time;
    if (data.hours !== undefined) entry.hours = String(data.hours);
    if (data.minutes !== undefined) entry.minutes = String(data.minutes);
    if (data.isBillable !== undefined) entry.isbillable = data.isBillable ? '1' : '0';
    if (data.tags !== undefined) entry.tags = data.tags;

    let response = await this.axios.put(`/time_entries/${safeSegment(timeEntryId)}.json`, {
      'time-entry': entry
    });
    return response.data;
  }

  async deleteTimeEntry(timeEntryId: string) {
    let response = await this.axios.delete(`/time_entries/${safeSegment(timeEntryId)}.json`);
    return response.data;
  }

  // ── Timers ────────────────────────────────────────────────

  async listTimers(params?: { projectId?: string; runningOnly?: boolean }) {
    let queryParams: Record<string, string> = {};
    if (params?.projectId) queryParams.projectId = params.projectId;
    if (params?.runningOnly) queryParams.runningTimersOnly = 'true';

    let response = await this.axios.get('/me/timers.json', { params: queryParams });
    return response.data;
  }

  // ── Milestones ────────────────────────────────────────────

  async listMilestones(params?: {
    projectId?: string;
    find?: string;
    page?: number;
    pageSize?: number;
  }) {
    let queryParams: Record<string, string> = {};
    if (params?.find) queryParams.status = params.find;
    if (params?.page) queryParams.page = String(params.page);
    if (params?.pageSize) queryParams.pageSize = String(params.pageSize);

    if (params?.projectId) queryParams.projectIds = params.projectId;
    let response = await this.axios.get('/projects/api/v3/milestones.json', {
      params: queryParams
    });
    return response.data;
  }

  async getMilestone(milestoneId: string) {
    let response = await this.axios.get(`/milestones/${safeSegment(milestoneId)}.json`);
    return response.data;
  }

  async createMilestone(
    projectId: string,
    data: {
      title: string;
      description?: string;
      deadline?: string;
      responsiblePartyIds?: string;
      tags?: string;
      notify?: boolean;
    }
  ) {
    let response = await this.axios.post(
      `/projects/${safeSegment(projectId)}/milestones.json`,
      {
        milestone: {
          title: data.title,
          description: data.description,
          deadline: data.deadline,
          'responsible-party-ids': data.responsiblePartyIds,
          tags: data.tags,
          notify: data.notify
        }
      }
    );
    return response.data;
  }

  async updateMilestone(
    milestoneId: string,
    data: {
      title?: string;
      description?: string;
      deadline?: string;
      responsiblePartyIds?: string;
      tags?: string;
    }
  ) {
    let response = await this.axios.put(`/milestones/${safeSegment(milestoneId)}.json`, {
      milestone: {
        title: data.title,
        description: data.description,
        deadline: data.deadline,
        'responsible-party-ids': data.responsiblePartyIds,
        tags: data.tags
      }
    });
    return response.data;
  }

  async completeMilestone(milestoneId: string) {
    let response = await this.axios.put(
      `/milestones/${safeSegment(milestoneId)}/complete.json`
    );
    return response.data;
  }

  async reopenMilestone(milestoneId: string) {
    let response = await this.axios.put(
      `/milestones/${safeSegment(milestoneId)}/uncomplete.json`
    );
    return response.data;
  }

  async deleteMilestone(milestoneId: string) {
    let response = await this.axios.delete(`/milestones/${safeSegment(milestoneId)}.json`);
    return response.data;
  }

  // ── People ────────────────────────────────────────────────

  async listPeople(params?: {
    page?: number;
    pageSize?: number;
    searchTerm?: string;
    projectId?: string;
  }) {
    let queryParams: Record<string, string> = {};
    if (params?.page) queryParams.page = String(params.page);
    if (params?.pageSize) queryParams.pageSize = String(params.pageSize);
    if (params?.searchTerm) queryParams.searchTerm = params.searchTerm;

    let path = params?.projectId
      ? `/projects/${safeSegment(params.projectId)}/people.json`
      : '/people.json';

    let response = await this.axios.get(path, { params: queryParams });
    return response.data;
  }

  async getPerson(personId: string) {
    let response = await this.axios.get(`/people/${safeSegment(personId)}.json`);
    return response.data;
  }

  async getCurrentUser() {
    let response = await this.axios.get('/me.json');
    if (response.data?.person?.id == null) {
      throw createApiServiceError(
        'Teamwork did not return the authenticated user. Reconnect the account.'
      );
    }
    return response.data;
  }

  // ── Companies ─────────────────────────────────────────────

  async listCompanies(params?: { page?: number; pageSize?: number }) {
    let queryParams: Record<string, string> = {};
    if (params?.page) queryParams.page = String(params.page);
    if (params?.pageSize) queryParams.pageSize = String(params.pageSize);

    let response = await this.axios.get('/companies.json', { params: queryParams });
    return response.data;
  }

  async getCompany(companyId: string) {
    let response = await this.axios.get(`/companies/${safeSegment(companyId)}.json`);
    return response.data;
  }

  // ── Messages ──────────────────────────────────────────────

  async listMessages(projectId: string, params?: { page?: number; pageSize?: number }) {
    let queryParams: Record<string, string> = {};
    if (params?.page) queryParams.page = String(params.page);
    if (params?.pageSize) queryParams.pageSize = String(params.pageSize);

    let response = await this.axios.get(`/projects/${safeSegment(projectId)}/posts.json`, {
      params: queryParams
    });
    return response.data;
  }

  async getMessage(messageId: string) {
    let response = await this.axios.get(`/posts/${safeSegment(messageId)}.json`);
    return response.data;
  }

  async createMessage(
    projectId: string,
    data: {
      title: string;
      body: string;
      categoryId?: string;
      tags?: string;
      notify?: string[];
    }
  ) {
    let response = await this.axios.post(`/projects/${safeSegment(projectId)}/posts.json`, {
      post: {
        title: data.title,
        body: data.body,
        'category-id': data.categoryId,
        tags: data.tags,
        notify: data.notify
      }
    });
    return response.data;
  }

  async updateMessage(
    messageId: string,
    data: {
      title?: string;
      body?: string;
      categoryId?: string;
      tags?: string;
    }
  ) {
    let response = await this.axios.put(`/posts/${safeSegment(messageId)}.json`, {
      post: {
        title: data.title,
        body: data.body,
        'category-id': data.categoryId,
        tags: data.tags
      }
    });
    return response.data;
  }

  async deleteMessage(messageId: string) {
    let response = await this.axios.delete(`/posts/${safeSegment(messageId)}.json`);
    return response.data;
  }

  // ── Comments ──────────────────────────────────────────────

  async getComments(
    resourceType: string,
    resourceId: string,
    params?: { page?: number; pageSize?: number }
  ) {
    let queryParams: Record<string, string> = {};
    if (params?.page) queryParams.page = String(params.page);
    if (params?.pageSize) queryParams.pageSize = String(params.pageSize);

    let response = await this.axios.get(
      `/${safeSegment(resourceType)}/${safeSegment(resourceId)}/comments.json`,
      {
        params: queryParams
      }
    );
    return response.data;
  }

  async createComment(
    resourceType: string,
    resourceId: string,
    data: {
      body: string;
      notify?: string[];
      contentType?: string;
    }
  ) {
    let response = await this.axios.post(
      `/${safeSegment(resourceType)}/${safeSegment(resourceId)}/comments.json`,
      {
        comment: {
          body: data.body,
          notify: data.notify,
          'content-type': data.contentType
        }
      }
    );
    return response.data;
  }

  async updateComment(commentId: string, data: { body: string }) {
    let response = await this.axios.put(`/comments/${safeSegment(commentId)}.json`, {
      comment: { body: data.body }
    });
    return response.data;
  }

  async deleteComment(commentId: string) {
    let response = await this.axios.delete(`/comments/${safeSegment(commentId)}.json`);
    return response.data;
  }

  // ── Tags ──────────────────────────────────────────────────

  async listTags(params?: { page?: number; pageSize?: number }) {
    let queryParams: Record<string, string> = {};
    if (params?.page) queryParams.page = String(params.page);
    if (params?.pageSize) queryParams.pageSize = String(params.pageSize);

    let response = await this.axios.get('/tags.json', { params: queryParams });
    return response.data;
  }

  async getActivityAccount(): Promise<unknown> {
    let response = await this.axios.get('/account.json');
    return response.data;
  }

  // ── Webhooks ──────────────────────────────────────────────

  async listWebhooks() {
    let response = await this.axios.get('/webhooks.json');
    return response.data;
  }

  async createWebhook(data: {
    url: string;
    events: string[];
    contentType?: string;
    version?: number;
    secret?: string;
  }) {
    let response = await this.axios.post('/webhooks.json', {
      webhook: {
        url: data.url,
        events: data.events,
        contentType: data.contentType || 'json',
        version: data.version || 2,
        secret: data.secret
      }
    });
    return response.data;
  }

  async deleteWebhook(webhookId: string) {
    let response = await this.axios.delete(`/webhooks/${safeSegment(webhookId)}.json`);
    return response.data;
  }

  // ── Activity / Latest Activity ────────────────────────────

  async listProjectActivityWindow(params: {
    startDate: string;
    endDate: string;
    pageSize: number;
  }): Promise<unknown> {
    let response = await this.axios.get('/projects/api/v3/latestactivity.json', {
      params: {
        ...params,
        activityTypes: 'project',
        orderBy: 'id',
        orderMode: 'asc',
        page: 1
      }
    });
    return response.data;
  }

  async getLatestActivity(params?: {
    page?: number;
    pageSize?: number;
    maxId?: string;
    sinceId?: string;
  }) {
    let queryParams: Record<string, string> = {};
    if (params?.page) queryParams.page = String(params.page);
    if (params?.pageSize) queryParams.pageSize = String(params.pageSize);
    if (params?.maxId) queryParams.maxId = params.maxId;
    if (params?.sinceId) queryParams.sinceId = params.sinceId;

    let response = await this.axios.get('/latestActivity.json', { params: queryParams });
    return response.data;
  }

  async getProjectActivity(
    projectId: string,
    params?: {
      page?: number;
      pageSize?: number;
      maxId?: string;
      sinceId?: string;
    }
  ) {
    let queryParams: Record<string, string> = {};
    if (params?.page) queryParams.page = String(params.page);
    if (params?.pageSize) queryParams.pageSize = String(params.pageSize);
    if (params?.maxId) queryParams.maxId = params.maxId;
    if (params?.sinceId) queryParams.sinceId = params.sinceId;

    let response = await this.axios.get(
      `/projects/${safeSegment(projectId)}/latestActivity.json`,
      {
        params: queryParams
      }
    );
    return response.data;
  }

  // ── Notebooks ─────────────────────────────────────────────

  async listNotebooks(projectId: string, params?: { page?: number; pageSize?: number }) {
    let queryParams: Record<string, string> = {};
    if (params?.page) queryParams.page = String(params.page);
    if (params?.pageSize) queryParams.pageSize = String(params.pageSize);

    let response = await this.axios.get(`/projects/${safeSegment(projectId)}/notebooks.json`, {
      params: queryParams
    });
    return response.data;
  }

  async getNotebook(notebookId: string) {
    let response = await this.axios.get(`/notebooks/${safeSegment(notebookId)}.json`);
    return response.data;
  }

  async createNotebook(
    projectId: string,
    data: {
      name: string;
      content: string;
      categoryId?: string;
      tags?: string;
      notify?: boolean;
    }
  ) {
    let response = await this.axios.post(
      `/projects/${safeSegment(projectId)}/notebooks.json`,
      {
        notebook: {
          name: data.name,
          content: data.content,
          'category-id': data.categoryId,
          tags: data.tags,
          notify: data.notify
        }
      }
    );
    return response.data;
  }

  async updateNotebook(
    notebookId: string,
    data: {
      name?: string;
      content?: string;
      categoryId?: string;
      tags?: string;
    }
  ) {
    let response = await this.axios.put(`/notebooks/${safeSegment(notebookId)}.json`, {
      notebook: {
        name: data.name,
        content: data.content,
        'category-id': data.categoryId,
        tags: data.tags
      }
    });
    return response.data;
  }

  async deleteNotebook(notebookId: string) {
    let response = await this.axios.delete(`/notebooks/${safeSegment(notebookId)}.json`);
    return response.data;
  }

  // ── Project People ────────────────────────────────────────

  async addPeopleToProject(projectId: string, personIds: string[]) {
    let response = await this.axios.post(`/projects/${safeSegment(projectId)}/people.json`, {
      add: {
        userIdList: personIds.join(',')
      }
    });
    return response.data;
  }

  async removePeopleFromProject(projectId: string, personIds: string[]) {
    let response = await this.axios.put(`/projects/${safeSegment(projectId)}/people.json`, {
      remove: {
        userIdList: personIds.join(',')
      }
    });
    return response.data;
  }
}
