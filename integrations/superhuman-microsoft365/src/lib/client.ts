import { createApiServiceError, createAxios, isApiErrorRecord } from 'slates';
import type { GraphListResponse, ItemBody, Message, Recipient, Subscription } from './types';

function escapeODataString(value: string): string {
  return value.replace(/'/g, "''");
}

let quoteMessageSearch = (search: string) =>
  `"${search.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

let hasControlChars = (value: string) => {
  for (let i = 0; i < value.length; i++) {
    let code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
};

let safeSegment = (value: string, label = 'id') => {
  if (
    typeof value !== 'string' ||
    value === '' ||
    value === '.' ||
    value === '..' ||
    /[/\\]/.test(value) ||
    hasControlChars(value)
  ) {
    throw createApiServiceError(`Invalid ${label}.`, {
      reason: 'superhuman_microsoft365_invalid_path_segment'
    });
  }
  return encodeURIComponent(value);
};

export class Client {
  private axios: ReturnType<typeof createAxios>;

  constructor(private readonly config: { token: string }) {
    this.axios = createAxios({
      baseURL: 'https://graph.microsoft.com/v1.0',
      allowAbsoluteUrls: false,
      headers: {
        Authorization: `Bearer ${config.token}`,
        'Content-Type': 'application/json'
      }
    });
  }

  async getMailboxIdentity(): Promise<unknown> {
    let response = await this.axios.get('/me', {
      params: { $select: 'id' },
      timeout: 5000
    });
    return response.data;
  }

  async getInboxIdentity(): Promise<unknown> {
    let response = await this.axios.get('/me/mailFolders/inbox', {
      params: { $select: 'id' },
      timeout: 5000
    });
    return response.data;
  }

  async getInboxDeltaPage(rawUrl: string): Promise<unknown> {
    let response: Response;
    try {
      let url = new URL(rawUrl);
      if (url.origin !== 'https://graph.microsoft.com' || url.username || url.password) {
        throw createApiServiceError('Invalid Microsoft Graph Inbox URL.');
      }
      // Generic HTTP tracing records response bodies, which contain private delta cursors.
      response = await fetch(url, {
        headers: {
          Authorization: `Bearer ${this.config.token}`,
          Prefer: 'odata.maxpagesize=100'
        },
        redirect: 'error',
        signal: AbortSignal.timeout(5000)
      });
    } catch {
      throw createApiServiceError('Microsoft Graph could not be reached for Inbox changes.', {
        reason: 'superhuman_microsoft365_inbox_request_failed'
      });
    }
    let body: unknown = await response.json().catch(() => undefined);
    if (!response.ok) {
      let code =
        isApiErrorRecord(body) && isApiErrorRecord(body.error) ? body.error.code : null;
      throw createApiServiceError('Microsoft Graph could not read Inbox changes.', {
        reason: 'superhuman_microsoft365_inbox_request_failed',
        upstreamStatus: response.status,
        upstreamCode:
          typeof code === 'string' && code.toLowerCase() === 'syncstatenotfound'
            ? 'syncstatenotfound'
            : undefined
      });
    }
    return body;
  }

  private graphRelativePath(nextLink: string): string {
    let base = 'https://graph.microsoft.com/v1.0/';
    let url: URL;
    try {
      url = new URL(nextLink, base);
    } catch {
      throw createApiServiceError('Microsoft Graph returned an invalid nextLink.');
    }
    if (
      url.origin !== 'https://graph.microsoft.com' ||
      !url.pathname.startsWith('/v1.0/') ||
      url.username ||
      url.password
    ) {
      throw createApiServiceError('Microsoft Graph returned an unexpected nextLink.');
    }
    return url.pathname.slice('/v1.0'.length) + url.search;
  }

  async listMessages(params?: {
    folderId?: string;
    top?: number;
    skip?: number;
    filter?: string;
    orderby?: string;
    search?: string;
    select?: string[];
  }): Promise<GraphListResponse<Message>> {
    let basePath = params?.folderId
      ? `/me/mailFolders/${safeSegment(params.folderId, 'folderId')}/messages`
      : '/me/messages';

    let queryParams: Record<string, string> = {};
    if (params?.top) queryParams.$top = String(params.top);
    if (params?.skip) queryParams.$skip = String(params.skip);
    if (params?.filter) queryParams.$filter = params.filter;
    if (params?.orderby && !params.search) queryParams.$orderby = params.orderby;
    if (params?.search) queryParams.$search = quoteMessageSearch(params.search);
    if (params?.select?.length) queryParams.$select = params.select.join(',');

    let headers: Record<string, string> = {};
    if (params?.search) {
      headers.ConsistencyLevel = 'eventual';
    }

    let response = await this.axios.get(basePath, { params: queryParams, headers });
    return response.data;
  }

  async getMessage(messageId: string, select?: string[]): Promise<Message> {
    let queryParams: Record<string, string> = {};
    if (select?.length) queryParams.$select = select.join(',');
    let response = await this.axios.get(
      `/me/messages/${safeSegment(messageId, 'messageId')}`,
      { params: queryParams }
    );
    return response.data;
  }

  async updateMessage(
    messageId: string,
    updates: {
      isRead?: boolean;
      importance?: 'low' | 'normal' | 'high';
      categories?: string[];
      flag?: { flagStatus: 'notFlagged' | 'complete' | 'flagged' };
      subject?: string;
      body?: ItemBody;
      toRecipients?: Recipient[];
      ccRecipients?: Recipient[];
      bccRecipients?: Recipient[];
    }
  ): Promise<Message> {
    let response = await this.axios.patch(
      `/me/messages/${safeSegment(messageId, 'messageId')}`,
      updates
    );
    return response.data;
  }

  async deleteMessage(messageId: string): Promise<void> {
    await this.axios.delete(`/me/messages/${safeSegment(messageId, 'messageId')}`);
  }

  async moveMessage(messageId: string, destinationFolderId: string): Promise<Message> {
    let response = await this.axios.post(
      `/me/messages/${safeSegment(messageId, 'messageId')}/move`,
      {
        destinationId: destinationFolderId
      }
    );
    return response.data;
  }

  async replyToMessage(messageId: string, comment: string, replyAll?: boolean): Promise<void> {
    let endpoint = replyAll ? 'replyAll' : 'reply';
    await this.axios.post(`/me/messages/${safeSegment(messageId, 'messageId')}/${endpoint}`, {
      comment
    });
  }

  async createReplyDraft(messageId: string): Promise<Message> {
    let response = await this.axios.post(
      `/me/messages/${safeSegment(messageId, 'messageId')}/createReply`,
      {}
    );
    return response.data;
  }

  async createReplyAllDraft(messageId: string): Promise<Message> {
    let response = await this.axios.post(
      `/me/messages/${safeSegment(messageId, 'messageId')}/createReplyAll`,
      {}
    );
    return response.data;
  }

  async sendDraft(messageId: string): Promise<void> {
    await this.axios.post(`/me/messages/${safeSegment(messageId, 'messageId')}/send`);
  }

  async listMessagesByConversation(
    conversationId: string,
    params?: { select?: string[]; orderby?: string; pageSize?: number }
  ): Promise<Message[]> {
    let escaped = escapeODataString(conversationId);
    let filter = `conversationId eq '${escaped}'`;
    let pageSize = params?.pageSize ?? 100;
    let select = params?.select;
    let orderby = params?.orderby ?? 'receivedDateTime asc';

    let all: Message[] = [];
    let nextLink: string | undefined;
    let first = true;

    while (true) {
      let response = first
        ? await this.axios.get<GraphListResponse<Message>>('/me/messages', {
            params: {
              $filter: filter,
              $top: String(pageSize),
              ...(select?.length ? { $select: select.join(',') } : {})
            }
          })
        : await this.axios.get<GraphListResponse<Message>>(this.graphRelativePath(nextLink!));

      let data = response.data;
      all.push(...data.value);
      nextLink = data['@odata.nextLink'];
      if (!nextLink) {
        break;
      }
      first = false;
    }

    if (orderby.startsWith('receivedDateTime')) {
      let descending = /\bdesc\b/i.test(orderby);
      all.sort((a, b) => {
        let left = a.receivedDateTime ? Date.parse(a.receivedDateTime) : 0;
        let right = b.receivedDateTime ? Date.parse(b.receivedDateTime) : 0;
        return descending ? right - left : left - right;
      });
    }

    return all;
  }

  async createSubscription(subscription: {
    changeType: string;
    notificationUrl: string;
    resource: string;
    expirationDateTime: string;
    clientState?: string;
  }): Promise<Subscription> {
    let response = await this.axios.post('/subscriptions', subscription);
    return response.data;
  }

  async deleteSubscription(subscriptionId: string): Promise<void> {
    await this.axios.delete(`/subscriptions/${safeSegment(subscriptionId, 'subscriptionId')}`);
  }
}
