import { createAxios } from 'slates';
import { clickupApiError, clickupServiceError } from './errors';

let safeSegment = (value: string | number) => {
  let segment = String(value);
  if (
    !segment ||
    segment === '.' ||
    segment === '..' ||
    /[/\\]/.test(segment) ||
    /\p{Cc}/u.test(segment)
  ) {
    throw clickupServiceError(`Invalid path segment: ${JSON.stringify(segment)}`);
  }
  return encodeURIComponent(segment);
};

let safeTagSegment = (value: string) => {
  if (!value || value === '.' || value === '..' || /\\/.test(value) || /\p{Cc}/u.test(value)) {
    throw clickupServiceError(`Invalid tag name: ${JSON.stringify(value)}`);
  }
  return encodeURIComponent(value);
};

type ClickUpAuth = {
  token: string;
  authType?: 'oauth' | 'personal_token';
};

let authorizationHeader = ({ token, authType }: ClickUpAuth) => {
  let trimmedToken = token.trim();
  let bearer = /^Bearer[ \t]+(.+)$/i.exec(trimmedToken);
  let credential = bearer?.[1] ?? trimmedToken;

  if (authType === 'oauth') return `Bearer ${credential}`;
  // Saved connections without authType still have ClickUp's personal token prefix.
  if (credential.startsWith('pk_') || (authType === 'personal_token' && !bearer)) {
    return credential;
  }
  return `Bearer ${credential}`;
};

export class ClickUpClient {
  private axios: ReturnType<typeof createAxios>;

  constructor(auth: ClickUpAuth) {
    this.axios = createAxios({
      baseURL: 'https://api.clickup.com/api/v2',
      headers: {
        Authorization: authorizationHeader(auth),
        'Content-Type': 'application/json'
      }
    });

    this.axios.interceptors.response.use(
      response => response,
      error => Promise.reject(clickupApiError(error))
    );
  }

  async getCurrentUser() {
    let response = await this.axios.get('/user');
    return response.data.user;
  }

  // ── Workspaces (Teams) ──

  async getWorkspaces() {
    let response = await this.axios.get('/team');
    return response.data.teams as any[];
  }

  // ── Spaces ──

  async getSpaces(teamId: string, archived?: boolean) {
    let response = await this.axios.get(`/team/${safeSegment(teamId)}/space`, {
      params: { archived: archived ?? false }
    });
    return response.data.spaces as any[];
  }

  async getSpace(spaceId: string) {
    let response = await this.axios.get(`/space/${safeSegment(spaceId)}`);
    return response.data as any;
  }

  async createSpace(
    teamId: string,
    data: { name: string; multipleAssignees?: boolean; features?: Record<string, any> }
  ) {
    let response = await this.axios.post(`/team/${safeSegment(teamId)}/space`, data);
    return response.data as any;
  }

  async updateSpace(
    spaceId: string,
    data: {
      name?: string;
      color?: string;
      private?: boolean;
      adminCanManage?: boolean;
      multipleAssignees?: boolean;
      features?: Record<string, any>;
    }
  ) {
    let response = await this.axios.put(`/space/${safeSegment(spaceId)}`, data);
    return response.data as any;
  }

  async deleteSpace(spaceId: string) {
    await this.axios.delete(`/space/${safeSegment(spaceId)}`);
  }

  // ── Folders ──

  async getFolders(spaceId: string, archived?: boolean) {
    let response = await this.axios.get(`/space/${safeSegment(spaceId)}/folder`, {
      params: { archived: archived ?? false }
    });
    return response.data.folders as any[];
  }

  async getFolder(folderId: string) {
    let response = await this.axios.get(`/folder/${safeSegment(folderId)}`);
    return response.data as any;
  }

  async createFolder(spaceId: string, data: { name: string }) {
    let response = await this.axios.post(`/space/${safeSegment(spaceId)}/folder`, data);
    return response.data as any;
  }

  async updateFolder(folderId: string, data: { name?: string }) {
    let response = await this.axios.put(`/folder/${safeSegment(folderId)}`, data);
    return response.data as any;
  }

  async deleteFolder(folderId: string) {
    await this.axios.delete(`/folder/${safeSegment(folderId)}`);
  }

  // ── Lists ──

  async getLists(folderId: string, archived?: boolean) {
    let response = await this.axios.get(`/folder/${safeSegment(folderId)}/list`, {
      params: { archived: archived ?? false }
    });
    return response.data.lists as any[];
  }

  async getFolderlessLists(spaceId: string, archived?: boolean) {
    let response = await this.axios.get(`/space/${safeSegment(spaceId)}/list`, {
      params: { archived: archived ?? false }
    });
    return response.data.lists as any[];
  }

  async getList(listId: string) {
    let response = await this.axios.get(`/list/${safeSegment(listId)}`);
    return response.data as any;
  }

  async createList(
    folderId: string,
    data: {
      name: string;
      content?: string;
      dueDate?: number;
      priority?: number;
      assignee?: number;
      status?: string;
    }
  ) {
    let response = await this.axios.post(`/folder/${safeSegment(folderId)}/list`, data);
    return response.data as any;
  }

  async createFolderlessList(
    spaceId: string,
    data: {
      name: string;
      content?: string;
      dueDate?: number;
      priority?: number;
      assignee?: number;
      status?: string;
    }
  ) {
    let response = await this.axios.post(`/space/${safeSegment(spaceId)}/list`, data);
    return response.data as any;
  }

  async updateList(
    listId: string,
    data: {
      name?: string;
      content?: string;
      dueDate?: number;
      dueDateTime?: boolean;
      priority?: number;
      assignee?: string;
      unsetStatus?: boolean;
    }
  ) {
    let response = await this.axios.put(`/list/${safeSegment(listId)}`, data);
    return response.data as any;
  }

  async deleteList(listId: string) {
    await this.axios.delete(`/list/${safeSegment(listId)}`);
  }

  // ── Tasks ──

  async getTasks(
    listId: string,
    params?: {
      archived?: boolean;
      page?: number;
      orderBy?: string;
      reverse?: boolean;
      subtasks?: boolean;
      statuses?: string[];
      includeClosed?: boolean;
      assignees?: string[];
      tags?: string[];
      dueDateGt?: number;
      dueDateLt?: number;
      dateCreatedGt?: number;
      dateCreatedLt?: number;
      dateUpdatedGt?: number;
      dateUpdatedLt?: number;
    }
  ) {
    let response = await this.axios.get(`/list/${safeSegment(listId)}/task`, {
      params: {
        archived: params?.archived,
        page: params?.page,
        order_by: params?.orderBy,
        reverse: params?.reverse,
        subtasks: params?.subtasks,
        statuses: params?.statuses,
        include_closed: params?.includeClosed,
        assignees: params?.assignees,
        tags: params?.tags,
        due_date_gt: params?.dueDateGt,
        due_date_lt: params?.dueDateLt,
        date_created_gt: params?.dateCreatedGt,
        date_created_lt: params?.dateCreatedLt,
        date_updated_gt: params?.dateUpdatedGt,
        date_updated_lt: params?.dateUpdatedLt
      }
    });
    return response.data as { tasks: any[] };
  }

  async getTask(taskId: string, params?: { includeSubtasks?: boolean }) {
    let response = await this.axios.get(`/task/${safeSegment(taskId)}`, {
      params: { include_subtasks: params?.includeSubtasks }
    });
    return response.data as any;
  }

  async createTask(
    listId: string,
    data: {
      name: string;
      description?: string;
      assignees?: number[];
      tags?: string[];
      status?: string;
      priority?: number | null;
      dueDate?: number;
      dueDateTime?: boolean;
      timeEstimate?: number;
      startDate?: number;
      startDatetime?: boolean;
      notifyAll?: boolean;
      parent?: string | null;
      linksTo?: string | null;
      checkRequiredCustomFields?: boolean;
      customFields?: { id: string; value: any }[];
    }
  ) {
    let response = await this.axios.post(`/list/${safeSegment(listId)}/task`, {
      name: data.name,
      description: data.description,
      assignees: data.assignees,
      tags: data.tags,
      status: data.status,
      priority: data.priority,
      due_date: data.dueDate,
      due_date_time: data.dueDateTime,
      time_estimate: data.timeEstimate,
      start_date: data.startDate,
      start_date_time: data.startDatetime,
      notify_all: data.notifyAll,
      parent: data.parent,
      links_to: data.linksTo,
      check_required_custom_fields: data.checkRequiredCustomFields,
      custom_fields: data.customFields
    });
    return response.data as any;
  }

  async updateTask(
    taskId: string,
    data: {
      name?: string;
      description?: string;
      assignees?: { add?: number[]; rem?: number[] };
      status?: string;
      priority?: number | null;
      dueDate?: number;
      dueDateTime?: boolean;
      timeEstimate?: number;
      startDate?: number;
      startDatetime?: boolean;
      parent?: string | null;
      archived?: boolean;
    }
  ) {
    let response = await this.axios.put(`/task/${safeSegment(taskId)}`, {
      name: data.name,
      description: data.description,
      assignees: data.assignees,
      status: data.status,
      priority: data.priority,
      due_date: data.dueDate,
      due_date_time: data.dueDateTime,
      time_estimate: data.timeEstimate,
      start_date: data.startDate,
      start_date_time: data.startDatetime,
      parent: data.parent,
      archived: data.archived
    });
    return response.data as any;
  }

  async deleteTask(taskId: string) {
    await this.axios.delete(`/task/${safeSegment(taskId)}`);
  }

  // ── Task Search ──

  async searchTasks(
    teamId: string,
    params?: {
      page?: number;
      orderBy?: string;
      reverse?: boolean;
      subtasks?: boolean;
      spaces?: string[];
      projectIds?: string[];
      listIds?: string[];
      statuses?: string[];
      includeClosed?: boolean;
      assignees?: string[];
      tags?: string[];
      dueDateGt?: number;
      dueDateLt?: number;
      dateCreatedGt?: number;
      dateCreatedLt?: number;
      dateUpdatedGt?: number;
      dateUpdatedLt?: number;
      includeMarkdownDescription?: boolean;
    }
  ) {
    let response = await this.axios.get(`/team/${safeSegment(teamId)}/task`, {
      params: {
        page: params?.page,
        order_by: params?.orderBy,
        reverse: params?.reverse,
        subtasks: params?.subtasks,
        space_ids: params?.spaces,
        project_ids: params?.projectIds,
        list_ids: params?.listIds,
        statuses: params?.statuses,
        include_closed: params?.includeClosed,
        assignees: params?.assignees,
        tags: params?.tags,
        due_date_gt: params?.dueDateGt,
        due_date_lt: params?.dueDateLt,
        date_created_gt: params?.dateCreatedGt,
        date_created_lt: params?.dateCreatedLt,
        date_updated_gt: params?.dateUpdatedGt,
        date_updated_lt: params?.dateUpdatedLt,
        include_markdown_description: params?.includeMarkdownDescription
      }
    });
    return response.data as { tasks: any[] };
  }

  // ── Comments ──

  async getTaskComments(taskId: string, params?: { start?: number; startId?: string }) {
    let response = await this.axios.get(`/task/${safeSegment(taskId)}/comment`, {
      params: { start: params?.start, start_id: params?.startId }
    });
    return response.data.comments as any[];
  }

  async createTaskComment(
    taskId: string,
    data: { commentText: string; assignee?: number; notifyAll?: boolean }
  ) {
    let response = await this.axios.post(`/task/${safeSegment(taskId)}/comment`, {
      comment_text: data.commentText,
      assignee: data.assignee,
      notify_all: data.notifyAll ?? true
    });
    return response.data as any;
  }

  async updateComment(
    commentId: string,
    data: { commentText: string; assignee?: number; resolved?: boolean }
  ) {
    let response = await this.axios.put(`/comment/${safeSegment(commentId)}`, {
      comment_text: data.commentText,
      assignee: data.assignee,
      resolved: data.resolved
    });
    return response.data as any;
  }

  async deleteComment(commentId: string) {
    await this.axios.delete(`/comment/${safeSegment(commentId)}`);
  }

  // ── Custom Fields ──

  async getAccessibleCustomFields(listId: string) {
    let response = await this.axios.get(`/list/${safeSegment(listId)}/field`);
    return response.data.fields as any[];
  }

  async setCustomFieldValue(taskId: string, fieldId: string, value: any) {
    let response = await this.axios.post(
      `/task/${safeSegment(taskId)}/field/${safeSegment(fieldId)}`,
      { value }
    );
    return response.data as any;
  }

  async removeCustomFieldValue(taskId: string, fieldId: string) {
    await this.axios.delete(`/task/${safeSegment(taskId)}/field/${safeSegment(fieldId)}`);
  }

  // ── Tags ──

  async getSpaceTags(spaceId: string) {
    let response = await this.axios.get(`/space/${safeSegment(spaceId)}/tag`);
    return response.data.tags as any[];
  }

  async createSpaceTag(
    spaceId: string,
    tag: { name: string; tagFg?: string; tagBg?: string }
  ) {
    let response = await this.axios.post(`/space/${safeSegment(spaceId)}/tag`, {
      tag: {
        name: tag.name,
        tag_fg: tag.tagFg,
        tag_bg: tag.tagBg
      }
    });
    return response.data as any;
  }

  async updateSpaceTag(
    spaceId: string,
    tagName: string,
    tag: { name?: string; tagFg?: string; tagBg?: string }
  ) {
    let response = await this.axios.put(
      `/space/${safeSegment(spaceId)}/tag/${safeTagSegment(tagName)}`,
      {
        tag: {
          name: tag.name,
          tag_fg: tag.tagFg,
          tag_bg: tag.tagBg
        }
      }
    );
    return response.data as any;
  }

  async deleteSpaceTag(spaceId: string, tagName: string) {
    await this.axios.delete(`/space/${safeSegment(spaceId)}/tag/${safeTagSegment(tagName)}`);
  }

  async addTagToTask(taskId: string, tagName: string) {
    let response = await this.axios.post(
      `/task/${safeSegment(taskId)}/tag/${safeTagSegment(tagName)}`
    );
    return response.data as any;
  }

  async removeTagFromTask(taskId: string, tagName: string) {
    await this.axios.delete(`/task/${safeSegment(taskId)}/tag/${safeTagSegment(tagName)}`);
  }

  // ── Time Tracking ──

  async getTimeEntries(
    teamId: string,
    params?: {
      startDate?: number;
      endDate?: number;
      assignee?: string;
      spaceId?: string;
      folderId?: string;
      listId?: string;
      taskId?: string;
    }
  ) {
    let response = await this.axios.get(`/team/${safeSegment(teamId)}/time_entries`, {
      params: {
        start_date: params?.startDate,
        end_date: params?.endDate,
        assignee: params?.assignee,
        include_location_names: true,
        space_id: params?.spaceId,
        folder_id: params?.folderId,
        list_id: params?.listId,
        task_id: params?.taskId
      }
    });
    return response.data.data as any[];
  }

  async createTimeEntry(
    teamId: string,
    data: {
      taskId?: string;
      description?: string;
      start: number;
      duration: number;
      assignee?: number;
      tags?: { name: string }[];
      billable?: boolean;
    }
  ) {
    let response = await this.axios.post(`/team/${safeSegment(teamId)}/time_entries`, {
      tid: data.taskId,
      description: data.description,
      start: data.start,
      duration: data.duration,
      assignee: data.assignee,
      tags: data.tags,
      billable: data.billable
    });
    return response.data.data as any;
  }

  async deleteTimeEntry(teamId: string, timerId: string) {
    let response = await this.axios.delete(
      `/team/${safeSegment(teamId)}/time_entries/${safeSegment(timerId)}`
    );
    return response.data as any;
  }

  async updateTimeEntry(
    teamId: string,
    timerId: string,
    data: {
      taskId?: string;
      description?: string;
      start?: number;
      end?: number;
      duration?: number;
      assignee?: number;
      tags?: { name: string }[];
      billable?: boolean;
    }
  ) {
    let response = await this.axios.put(
      `/team/${safeSegment(teamId)}/time_entries/${safeSegment(timerId)}`,
      {
        tid: data.taskId,
        description: data.description,
        start: data.start,
        end: data.end,
        duration: data.duration,
        assignee: data.assignee,
        tags: data.tags,
        billable: data.billable
      }
    );
    return response.data.data as any;
  }

  async startTimer(
    teamId: string,
    data: { taskId?: string; description?: string; billable?: boolean }
  ) {
    let response = await this.axios.post(`/team/${safeSegment(teamId)}/time_entries/start`, {
      tid: data.taskId,
      description: data.description,
      billable: data.billable
    });
    return response.data.data as any;
  }

  async stopTimer(teamId: string) {
    let response = await this.axios.post(`/team/${safeSegment(teamId)}/time_entries/stop`);
    return response.data.data as any;
  }

  async getRunningTimer(teamId: string, assignee?: string) {
    let response = await this.axios.get(`/team/${safeSegment(teamId)}/time_entries/current`, {
      params: { assignee }
    });
    return response.data.data as any;
  }

  // ── Goals ──

  async getGoals(teamId: string, includeCompleted?: boolean) {
    let response = await this.axios.get(`/team/${safeSegment(teamId)}/goal`, {
      params: { include_completed: includeCompleted }
    });
    return response.data.goals as any[];
  }

  async getGoal(goalId: string) {
    let response = await this.axios.get(`/goal/${safeSegment(goalId)}`);
    return response.data.goal as any;
  }

  async createGoal(
    teamId: string,
    data: {
      name: string;
      dueDate?: number;
      description?: string;
      multipleOwners?: boolean;
      owners?: number[];
      color?: string;
    }
  ) {
    let response = await this.axios.post(`/team/${safeSegment(teamId)}/goal`, data);
    return response.data.goal as any;
  }

  async updateGoal(
    goalId: string,
    data: {
      name?: string;
      dueDate?: number;
      description?: string;
      color?: string;
      addOwners?: number[];
      remOwners?: number[];
    }
  ) {
    let response = await this.axios.put(`/goal/${safeSegment(goalId)}`, data);
    return response.data.goal as any;
  }

  async deleteGoal(goalId: string) {
    await this.axios.delete(`/goal/${safeSegment(goalId)}`);
  }

  async createKeyResult(
    goalId: string,
    data: {
      name: string;
      owners?: number[];
      type: 'number' | 'currency' | 'boolean' | 'percentage' | 'automatic';
      stepsStart?: number;
      stepsEnd?: number;
      unit?: string;
      taskIds?: string[];
      listIds?: string[];
    }
  ) {
    let response = await this.axios.post(`/goal/${safeSegment(goalId)}/key_result`, {
      name: data.name,
      owners: data.owners,
      type: data.type,
      steps_start: data.stepsStart,
      steps_end: data.stepsEnd,
      unit: data.unit,
      task_ids: data.taskIds,
      list_ids: data.listIds
    });
    return response.data as any;
  }

  async updateKeyResult(
    keyResultId: string,
    data: {
      stepsCurrent?: number;
      note?: string;
    }
  ) {
    let response = await this.axios.put(`/key_result/${safeSegment(keyResultId)}`, {
      steps_current: data.stepsCurrent,
      note: data.note
    });
    return response.data as any;
  }

  async deleteKeyResult(keyResultId: string) {
    await this.axios.delete(`/key_result/${safeSegment(keyResultId)}`);
  }

  // ── Views ──

  async getSpaceViews(spaceId: string) {
    let response = await this.axios.get(`/space/${safeSegment(spaceId)}/view`);
    return response.data.views as any[];
  }

  async getFolderViews(folderId: string) {
    let response = await this.axios.get(`/folder/${safeSegment(folderId)}/view`);
    return response.data.views as any[];
  }

  async getListViews(listId: string) {
    let response = await this.axios.get(`/list/${safeSegment(listId)}/view`);
    return response.data.views as any[];
  }

  async getView(viewId: string) {
    let response = await this.axios.get(`/view/${safeSegment(viewId)}`);
    return response.data.view as any;
  }

  async getViewTasks(viewId: string, page?: number) {
    let response = await this.axios.get(`/view/${safeSegment(viewId)}/task`, {
      params: { page: page ?? 0 }
    });
    return response.data as { tasks: any[]; last_page: boolean };
  }

  // ── Members ──

  async getWorkspaceMembers(teamId: string) {
    let response = await this.axios.get(`/team/${safeSegment(teamId)}`);
    return (response.data.team?.members as any[]) ?? [];
  }

  async getListMembers(listId: string) {
    let response = await this.axios.get(`/list/${safeSegment(listId)}/member`);
    return response.data.members as any[];
  }

  async getTaskMembers(taskId: string) {
    let response = await this.axios.get(`/task/${safeSegment(taskId)}/member`);
    return response.data.members as any[];
  }

  // ── Webhooks ──

  async getWebhooks(teamId: string) {
    let response = await this.axios.get(`/team/${safeSegment(teamId)}/webhook`);
    return response.data.webhooks as any[];
  }

  async createWebhook(
    teamId: string,
    data: {
      endpoint: string;
      events: string[];
      spaceId?: string;
      folderId?: string;
      listId?: string;
      taskId?: string;
    }
  ) {
    let body: Record<string, any> = {
      endpoint: data.endpoint,
      events: data.events
    };
    if (data.spaceId) body.space_id = data.spaceId;
    if (data.folderId) body.folder_id = data.folderId;
    if (data.listId) body.list_id = data.listId;
    if (data.taskId) body.task_id = data.taskId;

    let response = await this.axios.post(`/team/${safeSegment(teamId)}/webhook`, body);
    return response.data as any;
  }

  async updateWebhook(
    webhookId: string,
    data: {
      endpoint?: string;
      events?: string[];
      status?: 'active' | 'inactive';
    }
  ) {
    let response = await this.axios.put(`/webhook/${safeSegment(webhookId)}`, data);
    return response.data as any;
  }

  async deleteWebhook(webhookId: string) {
    await this.axios.delete(`/webhook/${safeSegment(webhookId)}`);
  }

  // ── User ──

  async getAuthorizedUser() {
    let response = await this.axios.get('/user');
    return response.data.user as any;
  }

  // ── Task Checklists ──

  async createChecklist(taskId: string, name: string) {
    let response = await this.axios.post(`/task/${safeSegment(taskId)}/checklist`, { name });
    return response.data.checklist as any;
  }

  async updateChecklist(checklistId: string, data: { name?: string; position?: number }) {
    let response = await this.axios.put(`/checklist/${safeSegment(checklistId)}`, data);
    return response.data as any;
  }

  async createChecklistItem(checklistId: string, name: string, assignee?: number) {
    let response = await this.axios.post(
      `/checklist/${safeSegment(checklistId)}/checklist_item`,
      {
        name,
        assignee
      }
    );
    return response.data.checklist as any;
  }

  async updateChecklistItem(
    checklistId: string,
    checklistItemId: string,
    data: {
      name?: string;
      resolved?: boolean;
      assignee?: number | null;
      parent?: string | null;
    }
  ) {
    let response = await this.axios.put(
      `/checklist/${safeSegment(checklistId)}/checklist_item/${safeSegment(checklistItemId)}`,
      data
    );
    return response.data.checklist as any;
  }

  async deleteChecklistItem(checklistId: string, checklistItemId: string) {
    await this.axios.delete(
      `/checklist/${safeSegment(checklistId)}/checklist_item/${safeSegment(checklistItemId)}`
    );
  }

  async deleteChecklist(checklistId: string) {
    await this.axios.delete(`/checklist/${safeSegment(checklistId)}`);
  }
}
