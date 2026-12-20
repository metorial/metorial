import { buildApiServiceError, createApiServiceError, createAxios } from 'slates';
import { z } from 'zod';
import type {
  InsertTaskParams,
  ListTasksParams,
  MoveTaskParams,
  Task,
  TaskList,
  TaskListsResponse,
  TasksResponse
} from './types';

// Keeps the literal "@default" alias readable by Google; everything else is fully encoded.
let safeSegment = (value: string) => {
  if (
    typeof value !== 'string' ||
    !value ||
    value === '.' ||
    value === '..' ||
    /[/\\?#]/.test(value)
  ) {
    throw createApiServiceError('Invalid path identifier.', {
      reason: 'google_tasks_invalid_identifier'
    });
  }
  return encodeURIComponent(value).replace(/%40/g, '@');
};

export class GoogleTasksClient {
  private api;

  constructor(token: string) {
    this.api = createAxios({
      baseURL: 'https://tasks.googleapis.com/tasks/v1',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json'
      }
    });
  }

  async getAccountId(): Promise<string> {
    try {
      let response = await this.api.get('https://www.googleapis.com/oauth2/v2/userinfo', {
        allowAbsoluteUrls: true
      });
      let profile = z.object({ id: z.string().trim().min(1) }).safeParse(response.data);
      if (!profile.success) {
        throw createApiServiceError('Google did not return a valid account identity.', {
          reason: 'google_tasks_invalid_account'
        });
      }
      return profile.data.id;
    } catch (error) {
      throw buildApiServiceError(error, {
        providerLabel: 'Google Tasks',
        operation: 'resolve the connected Google account; authorize profile or email access',
        reason: 'google_tasks_account_error'
      });
    }
  }

  // ---- Task Lists ----

  async listTaskLists(params?: {
    maxResults?: number;
    pageToken?: string;
  }): Promise<TaskListsResponse> {
    let response = await this.api.get('/users/@me/lists', { params });
    return response.data;
  }

  async getAllTaskLists(): Promise<TaskList[]> {
    let allLists: TaskList[] = [];
    let pageToken: string | undefined;

    do {
      let response: TaskListsResponse = await this.listTaskLists({
        maxResults: 100,
        pageToken
      });
      if (response.items) {
        allLists.push(...response.items);
      }
      pageToken = response.nextPageToken ?? undefined;
    } while (pageToken);

    return allLists;
  }

  async getTaskList(taskListId: string): Promise<TaskList> {
    let response = await this.api.get(`/users/@me/lists/${safeSegment(taskListId)}`);
    return response.data;
  }

  async createTaskList(title: string): Promise<TaskList> {
    let response = await this.api.post('/users/@me/lists', { title });
    return response.data;
  }

  async updateTaskList(taskListId: string, title: string): Promise<TaskList> {
    let response = await this.api.patch(`/users/@me/lists/${safeSegment(taskListId)}`, {
      title
    });
    return response.data;
  }

  async deleteTaskList(taskListId: string): Promise<void> {
    await this.api.delete(`/users/@me/lists/${safeSegment(taskListId)}`);
  }

  // ---- Tasks ----

  async listTasks(taskListId: string, params?: ListTasksParams): Promise<TasksResponse> {
    let response = await this.api.get(`/lists/${safeSegment(taskListId)}/tasks`, { params });
    return response.data;
  }

  async getAllTasks(
    taskListId: string,
    params?: Omit<ListTasksParams, 'pageToken' | 'maxResults'>
  ): Promise<Task[]> {
    let allTasks: Task[] = [];
    let pageToken: string | undefined;

    do {
      let response: TasksResponse = await this.listTasks(taskListId, {
        ...params,
        maxResults: 100,
        pageToken
      });
      if (response.items) {
        allTasks.push(...response.items);
      }
      pageToken = response.nextPageToken ?? undefined;
    } while (pageToken);

    return allTasks;
  }

  async getTask(taskListId: string, taskId: string): Promise<Task> {
    let response = await this.api.get(
      `/lists/${safeSegment(taskListId)}/tasks/${safeSegment(taskId)}`
    );
    return response.data;
  }

  async createTask(
    taskListId: string,
    task: Pick<Task, 'title' | 'notes' | 'due' | 'status'>,
    positioning?: InsertTaskParams
  ): Promise<Task> {
    let response = await this.api.post(`/lists/${safeSegment(taskListId)}/tasks`, task, {
      params: positioning
    });
    return response.data;
  }

  async updateTask(
    taskListId: string,
    taskId: string,
    task: Pick<Task, 'title' | 'notes' | 'due' | 'status'>
  ): Promise<Task> {
    let response = await this.api.patch(
      `/lists/${safeSegment(taskListId)}/tasks/${safeSegment(taskId)}`,
      task
    );
    return response.data;
  }

  async deleteTask(taskListId: string, taskId: string): Promise<void> {
    await this.api.delete(`/lists/${safeSegment(taskListId)}/tasks/${safeSegment(taskId)}`);
  }

  async moveTask(taskListId: string, taskId: string, params?: MoveTaskParams): Promise<Task> {
    let response = await this.api.post(
      `/lists/${safeSegment(taskListId)}/tasks/${safeSegment(taskId)}/move`,
      {},
      {
        params
      }
    );
    return response.data;
  }

  async clearCompletedTasks(taskListId: string): Promise<void> {
    await this.api.post(`/lists/${safeSegment(taskListId)}/clear`, {});
  }
}
