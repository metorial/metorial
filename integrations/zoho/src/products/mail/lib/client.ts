import { createApiServiceError, createAxios } from 'slates';
import { safeSegment } from '../../../lib/safe-segment';

export let ZOHO_MAIL_API_ORIGINS = {
  us: 'https://mail.zoho.com',
  eu: 'https://mail.zoho.eu',
  in: 'https://mail.zoho.in',
  au: 'https://mail.zoho.com.au',
  jp: 'https://mail.zoho.jp',
  ca: 'https://mail.zohocloud.ca',
  sa: 'https://mail.zoho.sa'
} as const;

export let ZOHO_MAIL_OAUTH_API_ORIGINS = {
  us: 'https://www.zohoapis.com',
  eu: 'https://www.zohoapis.eu',
  in: 'https://www.zohoapis.in',
  au: 'https://www.zohoapis.com.au',
  jp: 'https://www.zohoapis.jp'
} as const;

type ZohoMailRegion = keyof typeof ZOHO_MAIL_API_ORIGINS;

type ZohoMailClientConfig = {
  token: string;
  region: string;
};

let zohoMailRegionSet = new Set<string>(Object.keys(ZOHO_MAIL_API_ORIGINS));

let requireZohoMailClientConfig = (config: ZohoMailClientConfig) => {
  if (typeof config?.token !== 'string' || !config.token) {
    throw createApiServiceError(
      'Zoho Mail authentication state is missing an access token. Reconnect the account.'
    );
  }
  if (typeof config.region !== 'string' || !zohoMailRegionSet.has(config.region)) {
    throw createApiServiceError(
      'Zoho Mail APIs are unavailable in the connected region. Use a region supported by Zoho Mail.'
    );
  }

  return config;
};

export class Client {
  private axios: ReturnType<typeof createAxios>;

  constructor(config: ZohoMailClientConfig) {
    let auth = requireZohoMailClientConfig(config);
    this.axios = createAxios({
      baseURL: `${ZOHO_MAIL_API_ORIGINS[auth.region as ZohoMailRegion]}/api`,
      allowAbsoluteUrls: false,
      headers: {
        Authorization: `Zoho-oauthtoken ${auth.token}`,
        'Content-Type': 'application/json',
        Accept: 'application/json'
      }
    });
  }

  // === Accounts ===

  async getAccounts(): Promise<any[]> {
    let response = await this.axios.get('/accounts');
    return response.data?.data || [];
  }

  async getAccount(accountId: string): Promise<any> {
    let response = await this.axios.get(`/accounts/${safeSegment(accountId)}`);
    return response.data?.data;
  }

  // === Folders ===

  async listFolders(accountId: string): Promise<any[]> {
    let response = await this.axios.get(`/accounts/${safeSegment(accountId)}/folders`);
    return response.data?.data || [];
  }

  async createFolder(
    accountId: string,
    folderName: string,
    parentFolderId?: string
  ): Promise<any> {
    let body: any = { folderName };
    if (parentFolderId) {
      body.parentFolderId = parentFolderId;
    }
    let response = await this.axios.post(`/accounts/${safeSegment(accountId)}/folders`, body);
    return response.data?.data;
  }

  async renameFolder(accountId: string, folderId: string, folderName: string): Promise<any> {
    let response = await this.axios.put(
      `/accounts/${safeSegment(accountId)}/folders/${safeSegment(folderId)}`,
      {
        mode: 'rename',
        folderName
      }
    );
    return response.data?.data;
  }

  async deleteFolder(accountId: string, folderId: string): Promise<any> {
    let response = await this.axios.delete(
      `/accounts/${safeSegment(accountId)}/folders/${safeSegment(folderId)}`
    );
    return response.data;
  }

  async emptyFolder(accountId: string, folderId: string): Promise<any> {
    let response = await this.axios.put(
      `/accounts/${safeSegment(accountId)}/folders/${safeSegment(folderId)}`,
      {
        mode: 'emptyFolder'
      }
    );
    return response.data;
  }

  async markFolderAsRead(accountId: string, folderId: string): Promise<any> {
    let response = await this.axios.put(
      `/accounts/${safeSegment(accountId)}/folders/${safeSegment(folderId)}`,
      {
        mode: 'markAsRead'
      }
    );
    return response.data;
  }

  // === Labels ===

  async listLabels(accountId: string): Promise<any[]> {
    let response = await this.axios.get(`/accounts/${safeSegment(accountId)}/labels`);
    return response.data?.data || [];
  }

  async createLabel(accountId: string, labelName: string, color?: string): Promise<any> {
    let body: any = { displayName: labelName };
    if (color) {
      body.color = color;
    }
    let response = await this.axios.post(`/accounts/${safeSegment(accountId)}/labels`, body);
    return response.data?.data;
  }

  async updateLabel(
    accountId: string,
    labelId: string,
    labelName: string,
    color?: string
  ): Promise<any> {
    let body: any = { displayName: labelName };
    if (color) {
      body.color = color;
    }
    let response = await this.axios.put(
      `/accounts/${safeSegment(accountId)}/labels/${safeSegment(labelId)}`,
      body
    );
    return response.data?.data;
  }

  async deleteLabel(accountId: string, labelId: string): Promise<any> {
    let response = await this.axios.delete(
      `/accounts/${safeSegment(accountId)}/labels/${safeSegment(labelId)}`
    );
    return response.data;
  }

  // === Messages ===

  async listMessages(
    accountId: string,
    params: {
      folderId?: string;
      start?: number;
      limit?: number;
      threadedMails?: boolean;
      includeto?: boolean;
      flagid?: number;
    } = {}
  ): Promise<any[]> {
    let queryParams: any = {};
    if (params.folderId) queryParams.folderId = params.folderId;
    if (params.start !== undefined) queryParams.start = params.start;
    if (params.limit !== undefined) queryParams.limit = params.limit;
    if (params.threadedMails !== undefined) queryParams.threadedMails = params.threadedMails;
    if (params.includeto !== undefined) queryParams.includeto = params.includeto;
    if (params.flagid !== undefined) queryParams.flagid = params.flagid;

    let response = await this.axios.get(`/accounts/${safeSegment(accountId)}/messages/view`, {
      params: queryParams
    });
    return response.data?.data || [];
  }

  async searchMessages(
    accountId: string,
    params: {
      searchKey: string;
      start?: number;
      limit?: number;
      receivedTime?: number;
      includeto?: boolean;
    }
  ): Promise<any[]> {
    let queryParams: any = { searchKey: params.searchKey };
    if (params.start !== undefined) queryParams.start = params.start;
    if (params.limit !== undefined) queryParams.limit = params.limit;
    if (params.receivedTime !== undefined) queryParams.receivedTime = params.receivedTime;
    if (params.includeto !== undefined) queryParams.includeto = params.includeto;

    let response = await this.axios.get(
      `/accounts/${safeSegment(accountId)}/messages/search`,
      {
        params: queryParams
      }
    );
    return response.data?.data || [];
  }

  async getMessageContent(
    accountId: string,
    folderId: string,
    messageId: string,
    includeBlockContent?: boolean
  ): Promise<any> {
    let params: any = {};
    if (includeBlockContent !== undefined) {
      params.includeBlockContent = includeBlockContent;
    }
    let response = await this.axios.get(
      `/accounts/${safeSegment(accountId)}/folders/${safeSegment(folderId)}/messages/${safeSegment(messageId)}/content`,
      { params }
    );
    return response.data?.data;
  }

  async getMessageMetadata(
    accountId: string,
    folderId: string,
    messageId: string
  ): Promise<any> {
    let response = await this.axios.get(
      `/accounts/${safeSegment(accountId)}/folders/${safeSegment(folderId)}/messages/${safeSegment(messageId)}/details`
    );
    return response.data?.data;
  }

  async sendEmail(
    accountId: string,
    email: {
      fromAddress: string;
      toAddress: string;
      ccAddress?: string;
      bccAddress?: string;
      subject: string;
      content: string;
      mailFormat?: string;
      askReceipt?: string;
      isSchedule?: boolean;
      scheduleType?: number;
      timeZone?: string;
      scheduleTime?: string;
    }
  ): Promise<any> {
    let response = await this.axios.post(
      `/accounts/${safeSegment(accountId)}/messages`,
      email
    );
    return response.data?.data;
  }

  async replyToEmail(
    accountId: string,
    messageId: string,
    reply: {
      fromAddress: string;
      toAddress: string;
      ccAddress?: string;
      bccAddress?: string;
      subject: string;
      content: string;
      mailFormat?: string;
    }
  ): Promise<any> {
    let response = await this.axios.post(
      `/accounts/${safeSegment(accountId)}/messages/${safeSegment(messageId)}`,
      {
        ...reply,
        action: 'reply'
      }
    );
    return response.data?.data;
  }

  async updateMessage(
    accountId: string,
    params: {
      mode: string;
      messageId: string | string[];
      [key: string]: any;
    }
  ): Promise<any> {
    let response = await this.axios.put(
      `/accounts/${safeSegment(accountId)}/updatemessage`,
      params
    );
    return response.data;
  }

  async deleteMessage(accountId: string, folderId: string, messageId: string): Promise<any> {
    let response = await this.axios.delete(
      `/accounts/${safeSegment(accountId)}/folders/${safeSegment(folderId)}/messages/${safeSegment(messageId)}`
    );
    return response.data;
  }

  // === Threads ===

  async updateThread(
    accountId: string,
    params: {
      mode: string;
      threadId: string | string[];
      [key: string]: any;
    }
  ): Promise<any> {
    let response = await this.axios.put(
      `/accounts/${safeSegment(accountId)}/updatethread`,
      params
    );
    return response.data;
  }

  // === Tasks ===

  async listPersonalTasks(
    params: { status?: string; priority?: string; start?: number; limit?: number } = {}
  ): Promise<any[]> {
    let response = await this.axios.get('/tasks/me', {
      params: { from: params.start, limit: params.limit }
    });
    return response.data?.data?.tasks || [];
  }

  async getPersonalTask(taskId: string): Promise<any> {
    let response = await this.axios.get(`/tasks/me/${safeSegment(taskId)}`);
    return response.data?.data;
  }

  async createPersonalTask(task: {
    title: string;
    description?: string;
    priority?: string;
    status?: string;
    dueDate?: string;
    reminder?: string;
    [key: string]: any;
  }): Promise<any> {
    let response = await this.axios.post('/tasks/me', task);
    return response.data?.data;
  }

  async updatePersonalTask(
    taskId: string,
    task: {
      title?: string;
      description?: string;
      priority?: string;
      status?: string;
      dueDate?: string;
      [key: string]: any;
    }
  ): Promise<any> {
    let response = await this.axios.put(`/tasks/me/${safeSegment(taskId)}`, task);
    return response.data?.data;
  }

  async deletePersonalTask(taskId: string): Promise<any> {
    let response = await this.axios.delete(`/tasks/me/${safeSegment(taskId)}`);
    return response.data;
  }

  async listGroupTasks(
    groupId: string,
    params: {
      status?: string;
      priority?: string;
      start?: number;
      limit?: number;
    } = {}
  ): Promise<any[]> {
    let response = await this.axios.get(`/tasks/groups/${safeSegment(groupId)}`, {
      params: { from: params.start, limit: params.limit }
    });
    return response.data?.data?.tasks || [];
  }

  async getGroupTask(groupId: string, taskId: string): Promise<any> {
    return (
      await this.axios.get(`/tasks/groups/${safeSegment(groupId)}/${safeSegment(taskId)}`)
    ).data?.data;
  }

  async createGroupTask(
    groupId: string,
    task: {
      title: string;
      description?: string;
      priority?: string;
      status?: string;
      dueDate?: string;
      [key: string]: any;
    }
  ): Promise<any> {
    let response = await this.axios.post(`/tasks/groups/${safeSegment(groupId)}`, task);
    return response.data?.data;
  }

  async updateGroupTask(
    groupId: string,
    taskId: string,
    task: {
      title?: string;
      description?: string;
      priority?: string;
      status?: string;
      dueDate?: string;
      [key: string]: any;
    }
  ): Promise<any> {
    let response = await this.axios.put(
      `/tasks/groups/${safeSegment(groupId)}/${safeSegment(taskId)}`,
      task
    );
    return response.data?.data;
  }

  async deleteGroupTask(groupId: string, taskId: string): Promise<any> {
    let response = await this.axios.delete(
      `/tasks/groups/${safeSegment(groupId)}/${safeSegment(taskId)}`
    );
    return response.data;
  }

  async listTaskGroups() {
    return (await this.axios.get('/tasks/groups')).data?.data?.groups || [];
  }
  async listNoteGroups() {
    return (await this.axios.get('/notes/groups')).data?.data || [];
  }
  async listBookmarkGroups() {
    return (await this.axios.get('/links/groups')).data?.data || [];
  }
  async updateGroupNote(groupId: string, noteId: string, note: Record<string, any>) {
    return (
      await this.axios.put(
        `/notes/groups/${safeSegment(groupId)}/${safeSegment(noteId)}`,
        note
      )
    ).data?.data;
  }
  async deleteGroupNote(groupId: string, noteId: string) {
    return (
      await this.axios.delete(`/notes/groups/${safeSegment(groupId)}/${safeSegment(noteId)}`)
    ).data;
  }
  async deleteGroupBookmark(groupId: string, bookmarkId: string) {
    return (
      await this.axios.delete(
        `/links/groups/${safeSegment(groupId)}/${safeSegment(bookmarkId)}`
      )
    ).data;
  }

  // === Notes ===

  async listPersonalNotes(params: { start?: number; limit?: number } = {}): Promise<any[]> {
    let response = await this.axios.get('/notes/me', {
      params: { after: params.start, limit: params.limit }
    });
    return response.data?.data?.list || [];
  }

  async createPersonalNote(note: {
    content: string;
    title?: string;
    bookId?: string;
    [key: string]: any;
  }): Promise<any> {
    let response = await this.axios.post('/notes/me', note);
    return response.data?.data;
  }

  async updatePersonalNote(
    noteId: string,
    note: {
      content?: string;
      title?: string;
      [key: string]: any;
    }
  ): Promise<any> {
    let response = await this.axios.put(`/notes/me/${safeSegment(noteId)}`, note);
    return response.data?.data;
  }

  async deletePersonalNote(noteId: string): Promise<any> {
    let response = await this.axios.delete(`/notes/me/${safeSegment(noteId)}`);
    return response.data;
  }

  async listGroupNotes(
    groupId: string,
    params: {
      start?: number;
      limit?: number;
    } = {}
  ): Promise<any[]> {
    let response = await this.axios.get(`/notes/groups/${safeSegment(groupId)}`, {
      params: { after: params.start, limit: params.limit }
    });
    return response.data?.data?.list || [];
  }

  async createGroupNote(
    groupId: string,
    note: {
      content: string;
      title?: string;
      bookId?: string;
      [key: string]: any;
    }
  ): Promise<any> {
    let response = await this.axios.post(`/notes/groups/${safeSegment(groupId)}`, note);
    return response.data?.data;
  }

  // === Bookmarks ===

  async listPersonalBookmarks(
    params: { start?: number; limit?: number } = {}
  ): Promise<any[]> {
    let response = await this.axios.get('/links/me', {
      params: { after: params.start, limit: params.limit }
    });
    return response.data?.data?.list || [];
  }

  async createPersonalBookmark(bookmark: {
    link: string;
    title?: string;
    description?: string;
    collectionId?: string;
    [key: string]: any;
  }): Promise<any> {
    let response = await this.axios.post('/links/me', bookmark);
    return response.data?.data;
  }

  async deletePersonalBookmark(bookmarkId: string): Promise<any> {
    let response = await this.axios.delete(`/links/me/${safeSegment(bookmarkId)}`);
    return response.data;
  }

  async listGroupBookmarks(
    groupId: string,
    params: {
      start?: number;
      limit?: number;
    } = {}
  ): Promise<any[]> {
    let response = await this.axios.get(`/links/groups/${safeSegment(groupId)}`, {
      params: { after: params.start, limit: params.limit }
    });
    return response.data?.data?.list || [];
  }

  async createGroupBookmark(
    groupId: string,
    bookmark: {
      url: string;
      name?: string;
      description?: string;
      collectionId?: string;
      [key: string]: any;
    }
  ): Promise<any> {
    let response = await this.axios.post(`/links/groups/${safeSegment(groupId)}`, bookmark);
    return response.data?.data;
  }

  // === Organization (Admin) ===

  async getOrganizationDetails(organizationId: string): Promise<any> {
    let response = await this.axios.get(`/organization/${safeSegment(organizationId)}`);
    return response.data?.data;
  }

  async getOrganizationStorage(organizationId: string): Promise<any> {
    let response = await this.axios.get(
      `/organization/${safeSegment(organizationId)}/storage`
    );
    return response.data?.data;
  }

  async listOrganizationUsers(
    organizationId: string,
    params: {
      start?: number;
      limit?: number;
    } = {}
  ): Promise<any[]> {
    let response = await this.axios.get(
      `/organization/${safeSegment(organizationId)}/accounts`,
      {
        params
      }
    );
    return response.data?.data || [];
  }

  async getOrganizationUser(organizationId: string, userId: string): Promise<any> {
    let response = await this.axios.get(
      `/organization/${safeSegment(organizationId)}/accounts/${safeSegment(userId)}`
    );
    return response.data?.data;
  }

  async createOrganizationUser(
    organizationId: string,
    user: {
      primaryEmailAddress: string;
      password: string;
      displayName?: string;
      role?: string;
      country?: string;
      [key: string]: any;
    }
  ): Promise<any> {
    let response = await this.axios.post(
      `/organization/${safeSegment(organizationId)}/accounts`,
      user
    );
    return response.data?.data;
  }

  async listOrganizationDomains(organizationId: string): Promise<any[]> {
    let response = await this.axios.get(
      `/organization/${safeSegment(organizationId)}/domains`
    );
    return response.data?.data || [];
  }

  async listOrganizationGroups(organizationId: string): Promise<any[]> {
    let response = await this.axios.get(`/organization/${safeSegment(organizationId)}/groups`);
    return response.data?.data || [];
  }

  async createOrganizationGroup(
    organizationId: string,
    group: {
      groupName: string;
      emailAddress: string;
      description?: string;
      [key: string]: any;
    }
  ): Promise<any> {
    let response = await this.axios.post(
      `/organization/${safeSegment(organizationId)}/groups`,
      group
    );
    return response.data?.data;
  }

  // === Signatures ===

  async listSignatures(): Promise<any[]> {
    let response = await this.axios.get('/accounts/signature');
    return response.data?.data || [];
  }

  async createSignature(signature: {
    signatureName: string;
    content: string;
    [key: string]: any;
  }): Promise<any> {
    let response = await this.axios.post('/accounts/signature', signature);
    return response.data?.data;
  }

  async updateSignature(
    signatureId: string,
    signature: {
      signatureName?: string;
      content?: string;
      [key: string]: any;
    }
  ): Promise<any> {
    let response = await this.axios.put(
      `/accounts/signature/${safeSegment(signatureId)}`,
      signature
    );
    return response.data?.data;
  }

  async deleteSignature(signatureId: string): Promise<any> {
    let response = await this.axios.delete(`/accounts/signature/${safeSegment(signatureId)}`);
    return response.data;
  }

  // === Logs (Admin) ===

  async getLoginHistory(
    organizationId: string,
    params: {
      start?: number;
      limit?: number;
    } = {}
  ): Promise<any[]> {
    let response = await this.axios.get(
      `/organization/${safeSegment(organizationId)}/accounts/reports/loginHistory`,
      { params }
    );
    return response.data?.data || [];
  }

  async getAuditLogs(
    organizationId: string,
    params: {
      start?: number;
      limit?: number;
    } = {}
  ): Promise<any[]> {
    let response = await this.axios.get(
      `/organization/${safeSegment(organizationId)}/activity`,
      {
        params
      }
    );
    return response.data?.data || [];
  }
}
