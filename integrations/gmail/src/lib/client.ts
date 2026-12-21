import { Buffer } from 'node:buffer';
import { createApiServiceError, createAxios, pickDefined } from 'slates';
import { buildMimeMessage, encodeBase64Url, encodeMimeMessage } from './mime';

let gmailAxios = createAxios({
  baseURL: 'https://gmail.googleapis.com/gmail/v1/'
});

let safeSegment = (value: string, label: string) => {
  let segment = String(value ?? '').trim();
  if (
    !segment ||
    segment === '.' ||
    segment === '..' ||
    /[/\\]/.test(segment) ||
    [...segment].some(char => char.charCodeAt(0) < 0x20 || char.charCodeAt(0) === 0x7f)
  ) {
    throw createApiServiceError(`Invalid Gmail ${label}.`, {
      reason: 'gmail_invalid_path_segment'
    });
  }
  return encodeURIComponent(segment);
};

let GET_MESSAGES_CONCURRENCY = 4;

export interface MessageHeader {
  name: string;
  value: string;
}

export interface MessagePart {
  partId: string;
  mimeType: string;
  filename: string;
  headers: MessageHeader[];
  body: {
    attachmentId?: string;
    size: number;
    data?: string;
  };
  parts?: MessagePart[];
}

export interface GmailMessage {
  id: string;
  threadId: string;
  labelIds?: string[];
  snippet: string;
  historyId: string;
  internalDate: string;
  payload: MessagePart;
  sizeEstimate: number;
  raw?: string;
}

export interface GmailHistoryPage {
  history?: Array<{
    id: string;
    messagesAdded?: Array<{ message: { id: string; threadId?: string } }>;
  }>;
  nextPageToken?: string;
  historyId: string;
}

export interface InsertedGmailMessage {
  id: string;
  threadId?: string;
  labelIds?: string[];
  sizeEstimate?: number;
  internalDate?: string;
}

export type InternalDateSource = 'receivedTime' | 'dateHeader';

export interface MessageInsertionParams {
  /** base64url-encoded RFC 822 message. */
  raw: string;
  labelIds?: string[];
  threadId?: string;
  internalDateSource?: InternalDateSource;
  deleted?: boolean;
}

export interface GmailThread {
  id: string;
  historyId: string;
  snippet: string;
  messages?: GmailMessage[];
}

export interface GmailLabel {
  id: string;
  name: string;
  messageListVisibility?: string;
  labelListVisibility?: string;
  type: string;
  messagesTotal?: number;
  messagesUnread?: number;
  threadsTotal?: number;
  threadsUnread?: number;
  color?: {
    textColor: string;
    backgroundColor: string;
  };
}

export interface GmailDraft {
  id: string;
  message: GmailMessage;
}

export interface VacationSettings {
  enableAutoReply: boolean;
  responseSubject?: string;
  responseBodyPlainText?: string;
  responseBodyHtml?: string;
  restrictToContacts?: boolean;
  restrictToDomain?: boolean;
  startTime?: string;
  endTime?: string;
}

export interface GmailFilter {
  id: string;
  criteria: {
    from?: string;
    to?: string;
    subject?: string;
    query?: string;
    negatedQuery?: string;
    hasAttachment?: boolean;
    excludeChats?: boolean;
    size?: number;
    sizeComparison?: string;
  };
  action: {
    addLabelIds?: string[];
    removeLabelIds?: string[];
    forward?: string;
  };
}

export interface ImapSettings {
  enabled: boolean;
  autoExpunge: boolean;
  expungeBehavior: 'expungeBehaviorUnspecified' | 'archive' | 'trash' | 'deleteForever';
  maxFolderSize: number;
}

export interface PopSettings {
  accessWindow: 'accessWindowUnspecified' | 'disabled' | 'fromNowOn' | 'allMail';
  disposition: 'dispositionUnspecified' | 'leaveInInbox' | 'archive' | 'trash' | 'markRead';
}

export interface LanguageSettings {
  displayLanguage: string;
}

export type AutoForwardingDisposition =
  | 'dispositionUnspecified'
  | 'leaveInInbox'
  | 'archive'
  | 'trash'
  | 'markRead';

export interface AutoForwardingSettings {
  enabled?: boolean;
  emailAddress?: string;
  disposition?: AutoForwardingDisposition;
}

export class Client {
  private token: string;
  private userId: string;

  constructor(config: { token: string; userId: string }) {
    this.token = config.token;
    this.userId = config.userId;
  }

  private get userPath() {
    return safeSegment(this.userId, 'user ID');
  }

  private headers() {
    return {
      Authorization: `Bearer ${this.token}`
    };
  }

  // ── Profile ──

  async getProfile(): Promise<{
    emailAddress: string;
    messagesTotal: number;
    threadsTotal: number;
    historyId: string;
  }> {
    let response = await gmailAxios.get(`users/${this.userPath}/profile`, {
      headers: this.headers()
    });
    return response.data;
  }

  async getCurrentUser(): Promise<{ id: string; email: string }> {
    const response = await gmailAxios.get('https://www.googleapis.com/oauth2/v2/userinfo', {
      allowAbsoluteUrls: true,
      headers: this.headers()
    });
    return response.data;
  }

  async watchMailbox(topicName: string): Promise<{ historyId: string; expiration: string }> {
    const response = await gmailAxios.post(
      `users/${this.userPath}/watch`,
      { topicName },
      { headers: this.headers() }
    );
    return response.data;
  }

  async stopMailboxWatch(): Promise<void> {
    await gmailAxios.post(
      `users/${this.userPath}/stop`,
      {},
      {
        headers: this.headers()
      }
    );
  }

  async listHistory(startHistoryId: string, pageToken?: string): Promise<GmailHistoryPage> {
    const response = await gmailAxios.get(`users/${this.userPath}/history`, {
      headers: this.headers(),
      params: { startHistoryId, pageToken, historyTypes: 'messageAdded', maxResults: 500 }
    });
    return response.data;
  }

  // ── Messages ──

  async listMessages(params: {
    query?: string;
    labelIds?: string[];
    maxResults?: number;
    pageToken?: string;
    includeSpamTrash?: boolean;
  }): Promise<{
    messages: Array<{ id: string; threadId: string }>;
    nextPageToken?: string;
    resultSizeEstimate: number;
  }> {
    let response = await gmailAxios.get(`users/${this.userPath}/messages`, {
      headers: this.headers(),
      params: {
        q: params.query,
        labelIds: params.labelIds,
        maxResults: params.maxResults || 20,
        pageToken: params.pageToken,
        includeSpamTrash: params.includeSpamTrash
      }
    });
    return {
      messages: response.data.messages || [],
      nextPageToken: response.data.nextPageToken,
      resultSizeEstimate: response.data.resultSizeEstimate || 0
    };
  }

  async getMessage(messageId: string, format?: string): Promise<GmailMessage> {
    let response = await gmailAxios.get(
      `users/${this.userPath}/messages/${safeSegment(messageId, 'message ID')}`,
      {
        headers: this.headers(),
        params: { format: format || 'full' }
      }
    );
    return response.data;
  }

  async getMessages(
    messageIds: string[],
    format?: string,
    concurrency = GET_MESSAGES_CONCURRENCY
  ): Promise<GmailMessage[]> {
    let results: GmailMessage[] = new Array(messageIds.length);
    let next = 0;
    let failed = false;
    let worker = async () => {
      while (!failed && next < messageIds.length) {
        let index = next++;
        try {
          results[index] = await this.getMessage(messageIds[index]!, format);
        } catch (error) {
          failed = true;
          throw error;
        }
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(concurrency, messageIds.length) }, () => worker())
    );
    return results;
  }

  async sendMessage(params: {
    to: string[];
    cc?: string[];
    bcc?: string[];
    subject: string;
    body: string;
    isHtml?: boolean;
    threadId?: string;
    inReplyTo?: string;
    references?: string;
    attachments?: Array<{ filename: string; mimeType: string; content: string }>;
  }): Promise<GmailMessage> {
    let encoded = encodeMimeMessage(buildMimeMessage(params));

    let payload: Record<string, string> = { raw: encoded };
    if (params.threadId) {
      payload.threadId = params.threadId;
    }

    let response = await gmailAxios.post(`users/${this.userPath}/messages/send`, payload, {
      headers: this.headers()
    });
    return response.data;
  }

  async sendRawMessage(raw: string): Promise<GmailMessage> {
    let response = await gmailAxios.post(
      `users/${this.userPath}/messages/send`,
      { raw: encodeBase64Url(raw) },
      { headers: this.headers() }
    );
    return response.data;
  }

  async importMessage(
    params: MessageInsertionParams & {
      neverMarkSpam?: boolean;
      processForCalendar?: boolean;
    }
  ): Promise<InsertedGmailMessage> {
    let response = await gmailAxios.post(
      `users/${this.userPath}/messages/import`,
      pickDefined({ raw: params.raw, labelIds: params.labelIds, threadId: params.threadId }),
      {
        headers: this.headers(),
        params: pickDefined({
          internalDateSource: params.internalDateSource,
          neverMarkSpam: params.neverMarkSpam,
          processForCalendar: params.processForCalendar,
          deleted: params.deleted
        })
      }
    );
    return response.data;
  }

  async insertMessage(params: MessageInsertionParams): Promise<InsertedGmailMessage> {
    let response = await gmailAxios.post(
      `users/${this.userPath}/messages`,
      pickDefined({ raw: params.raw, labelIds: params.labelIds, threadId: params.threadId }),
      {
        headers: this.headers(),
        params: pickDefined({
          internalDateSource: params.internalDateSource,
          deleted: params.deleted
        })
      }
    );
    return response.data;
  }

  async modifyMessage(
    messageId: string,
    addLabelIds?: string[],
    removeLabelIds?: string[]
  ): Promise<GmailMessage> {
    let response = await gmailAxios.post(
      `users/${this.userPath}/messages/${safeSegment(messageId, 'message ID')}/modify`,
      {
        addLabelIds: addLabelIds || [],
        removeLabelIds: removeLabelIds || []
      },
      {
        headers: this.headers()
      }
    );
    return response.data;
  }

  async trashMessage(messageId: string): Promise<GmailMessage> {
    let response = await gmailAxios.post(
      `users/${this.userPath}/messages/${safeSegment(messageId, 'message ID')}/trash`,
      {},
      {
        headers: this.headers()
      }
    );
    return response.data;
  }

  async untrashMessage(messageId: string): Promise<GmailMessage> {
    let response = await gmailAxios.post(
      `users/${this.userPath}/messages/${safeSegment(messageId, 'message ID')}/untrash`,
      {},
      {
        headers: this.headers()
      }
    );
    return response.data;
  }

  async deleteMessage(messageId: string): Promise<void> {
    await gmailAxios.delete(
      `users/${this.userPath}/messages/${safeSegment(messageId, 'message ID')}`,
      {
        headers: this.headers()
      }
    );
  }

  async batchModifyMessages(
    messageIds: string[],
    addLabelIds?: string[],
    removeLabelIds?: string[]
  ): Promise<void> {
    await gmailAxios.post(
      `users/${this.userPath}/messages/batchModify`,
      {
        ids: messageIds,
        addLabelIds: addLabelIds || [],
        removeLabelIds: removeLabelIds || []
      },
      {
        headers: this.headers()
      }
    );
  }

  async getAttachment(
    messageId: string,
    attachmentId: string
  ): Promise<{ size: number; data: string }> {
    let response = await gmailAxios.get(
      `users/${this.userPath}/messages/${safeSegment(messageId, 'message ID')}/attachments/${safeSegment(attachmentId, 'attachment ID')}`,
      {
        headers: this.headers()
      }
    );
    return response.data;
  }

  // ── Threads ──

  async listThreads(params: {
    query?: string;
    labelIds?: string[];
    maxResults?: number;
    pageToken?: string;
    includeSpamTrash?: boolean;
  }): Promise<{
    threads: Array<{ id: string; snippet?: string; historyId?: string }>;
    nextPageToken?: string;
    resultSizeEstimate: number;
  }> {
    let response = await gmailAxios.get(`users/${this.userPath}/threads`, {
      headers: this.headers(),
      params: {
        q: params.query,
        labelIds: params.labelIds,
        maxResults: params.maxResults || 20,
        pageToken: params.pageToken,
        includeSpamTrash: params.includeSpamTrash
      }
    });
    return {
      threads: response.data.threads || [],
      nextPageToken: response.data.nextPageToken,
      resultSizeEstimate: response.data.resultSizeEstimate || 0
    };
  }

  async getThread(threadId: string, format?: string): Promise<GmailThread> {
    let response = await gmailAxios.get(
      `users/${this.userPath}/threads/${safeSegment(threadId, 'thread ID')}`,
      {
        headers: this.headers(),
        params: { format: format || 'full' }
      }
    );
    return response.data;
  }

  async modifyThread(
    threadId: string,
    addLabelIds?: string[],
    removeLabelIds?: string[]
  ): Promise<GmailThread> {
    let response = await gmailAxios.post(
      `users/${this.userPath}/threads/${safeSegment(threadId, 'thread ID')}/modify`,
      {
        addLabelIds: addLabelIds || [],
        removeLabelIds: removeLabelIds || []
      },
      {
        headers: this.headers()
      }
    );
    return response.data;
  }

  async trashThread(threadId: string): Promise<GmailThread> {
    let response = await gmailAxios.post(
      `users/${this.userPath}/threads/${safeSegment(threadId, 'thread ID')}/trash`,
      {},
      {
        headers: this.headers()
      }
    );
    return response.data;
  }

  async untrashThread(threadId: string): Promise<GmailThread> {
    let response = await gmailAxios.post(
      `users/${this.userPath}/threads/${safeSegment(threadId, 'thread ID')}/untrash`,
      {},
      {
        headers: this.headers()
      }
    );
    return response.data;
  }

  async deleteThread(threadId: string): Promise<void> {
    await gmailAxios.delete(
      `users/${this.userPath}/threads/${safeSegment(threadId, 'thread ID')}`,
      {
        headers: this.headers()
      }
    );
  }

  // ── Labels ──

  async listLabels(): Promise<GmailLabel[]> {
    let response = await gmailAxios.get(`users/${this.userPath}/labels`, {
      headers: this.headers()
    });
    return response.data.labels || [];
  }

  async getLabel(labelId: string): Promise<GmailLabel> {
    let response = await gmailAxios.get(
      `users/${this.userPath}/labels/${safeSegment(labelId, 'label ID')}`,
      {
        headers: this.headers()
      }
    );
    return response.data;
  }

  async createLabel(params: {
    name: string;
    messageListVisibility?: string;
    labelListVisibility?: string;
    backgroundColor?: string;
    textColor?: string;
  }): Promise<GmailLabel> {
    let body: Record<string, any> = {
      name: params.name,
      messageListVisibility: params.messageListVisibility,
      labelListVisibility: params.labelListVisibility
    };
    if (params.backgroundColor || params.textColor) {
      body.color = {
        backgroundColor: params.backgroundColor,
        textColor: params.textColor
      };
    }
    let response = await gmailAxios.post(`users/${this.userPath}/labels`, body, {
      headers: this.headers()
    });
    return response.data;
  }

  async updateLabel(
    labelId: string,
    params: {
      name?: string;
      messageListVisibility?: string;
      labelListVisibility?: string;
      backgroundColor?: string;
      textColor?: string;
    }
  ): Promise<GmailLabel> {
    let body: Record<string, any> = {
      id: labelId
    };
    if (params.name !== undefined) body.name = params.name;
    if (params.messageListVisibility !== undefined)
      body.messageListVisibility = params.messageListVisibility;
    if (params.labelListVisibility !== undefined)
      body.labelListVisibility = params.labelListVisibility;
    if (params.backgroundColor || params.textColor) {
      body.color = {
        backgroundColor: params.backgroundColor,
        textColor: params.textColor
      };
    }
    let response = await gmailAxios.patch(
      `users/${this.userPath}/labels/${safeSegment(labelId, 'label ID')}`,
      body,
      {
        headers: this.headers()
      }
    );
    return response.data;
  }

  async deleteLabel(labelId: string): Promise<void> {
    await gmailAxios.delete(
      `users/${this.userPath}/labels/${safeSegment(labelId, 'label ID')}`,
      {
        headers: this.headers()
      }
    );
  }

  // ── Drafts ──

  async listDrafts(params: {
    maxResults?: number;
    pageToken?: string;
    query?: string;
  }): Promise<{
    drafts: Array<{ id: string; message: { id: string; threadId: string } }>;
    nextPageToken?: string;
    resultSizeEstimate: number;
  }> {
    let response = await gmailAxios.get(`users/${this.userPath}/drafts`, {
      headers: this.headers(),
      params: {
        maxResults: params.maxResults || 20,
        pageToken: params.pageToken,
        q: params.query
      }
    });
    return {
      drafts: response.data.drafts || [],
      nextPageToken: response.data.nextPageToken,
      resultSizeEstimate: response.data.resultSizeEstimate || 0
    };
  }

  async getDraft(draftId: string, format?: string): Promise<GmailDraft> {
    let response = await gmailAxios.get(
      `users/${this.userPath}/drafts/${safeSegment(draftId, 'draft ID')}`,
      {
        headers: this.headers(),
        params: { format: format || 'full' }
      }
    );
    return response.data;
  }

  async createDraft(params: {
    to: string[];
    cc?: string[];
    bcc?: string[];
    subject: string;
    body: string;
    isHtml?: boolean;
    threadId?: string;
  }): Promise<GmailDraft> {
    let encoded = encodeMimeMessage(buildMimeMessage(params));

    let payload: Record<string, any> = {
      message: { raw: encoded }
    };
    if (params.threadId) {
      payload.message.threadId = params.threadId;
    }

    let response = await gmailAxios.post(`users/${this.userPath}/drafts`, payload, {
      headers: this.headers()
    });
    return response.data;
  }

  async updateDraft(
    draftId: string,
    params: {
      to: string[];
      cc?: string[];
      bcc?: string[];
      subject: string;
      body: string;
      isHtml?: boolean;
      threadId?: string;
    }
  ): Promise<GmailDraft> {
    let encoded = encodeMimeMessage(buildMimeMessage(params));

    let payload: Record<string, any> = {
      message: { raw: encoded }
    };
    if (params.threadId) {
      payload.message.threadId = params.threadId;
    }

    let response = await gmailAxios.put(
      `users/${this.userPath}/drafts/${safeSegment(draftId, 'draft ID')}`,
      payload,
      {
        headers: this.headers()
      }
    );
    return response.data;
  }

  async sendDraft(draftId: string): Promise<GmailMessage> {
    let response = await gmailAxios.post(
      `users/${this.userPath}/drafts/send`,
      {
        id: draftId
      },
      {
        headers: this.headers()
      }
    );
    return response.data;
  }

  async deleteDraft(draftId: string): Promise<void> {
    await gmailAxios.delete(
      `users/${this.userPath}/drafts/${safeSegment(draftId, 'draft ID')}`,
      {
        headers: this.headers()
      }
    );
  }

  // ── Settings ──

  async getVacationSettings(): Promise<VacationSettings> {
    let response = await gmailAxios.get(`users/${this.userPath}/settings/vacation`, {
      headers: this.headers()
    });
    return response.data;
  }

  async updateVacationSettings(settings: VacationSettings): Promise<VacationSettings> {
    let response = await gmailAxios.put(`users/${this.userPath}/settings/vacation`, settings, {
      headers: this.headers()
    });
    return response.data;
  }

  async getImapSettings(): Promise<ImapSettings> {
    let response = await gmailAxios.get(`users/${this.userPath}/settings/imap`, {
      headers: this.headers()
    });
    return response.data;
  }

  async updateImapSettings(settings: Partial<ImapSettings>): Promise<ImapSettings> {
    let response = await gmailAxios.put(`users/${this.userPath}/settings/imap`, settings, {
      headers: this.headers()
    });
    return response.data;
  }

  async getPopSettings(): Promise<PopSettings> {
    let response = await gmailAxios.get(`users/${this.userPath}/settings/pop`, {
      headers: this.headers()
    });
    return response.data;
  }

  async updatePopSettings(settings: Partial<PopSettings>): Promise<PopSettings> {
    let response = await gmailAxios.put(`users/${this.userPath}/settings/pop`, settings, {
      headers: this.headers()
    });
    return response.data;
  }

  async getLanguageSettings(): Promise<LanguageSettings> {
    let response = await gmailAxios.get(`users/${this.userPath}/settings/language`, {
      headers: this.headers()
    });
    return response.data;
  }

  async updateLanguageSettings(settings: LanguageSettings): Promise<LanguageSettings> {
    let response = await gmailAxios.put(`users/${this.userPath}/settings/language`, settings, {
      headers: this.headers()
    });
    return response.data;
  }

  async listFilters(): Promise<GmailFilter[]> {
    let response = await gmailAxios.get(`users/${this.userPath}/settings/filters`, {
      headers: this.headers()
    });
    return response.data.filter || [];
  }

  async getFilter(filterId: string): Promise<GmailFilter> {
    let response = await gmailAxios.get(
      `users/${this.userPath}/settings/filters/${safeSegment(filterId, 'filter ID')}`,
      {
        headers: this.headers()
      }
    );
    return response.data;
  }

  async createFilter(params: {
    criteria: {
      from?: string;
      to?: string;
      subject?: string;
      query?: string;
      negatedQuery?: string;
      hasAttachment?: boolean;
      excludeChats?: boolean;
    };
    action: {
      addLabelIds?: string[];
      removeLabelIds?: string[];
      forward?: string;
    };
  }): Promise<GmailFilter> {
    let response = await gmailAxios.post(`users/${this.userPath}/settings/filters`, params, {
      headers: this.headers()
    });
    return response.data;
  }

  async deleteFilter(filterId: string): Promise<void> {
    await gmailAxios.delete(
      `users/${this.userPath}/settings/filters/${safeSegment(filterId, 'filter ID')}`,
      {
        headers: this.headers()
      }
    );
  }

  async listForwardingAddresses(): Promise<
    Array<{ forwardingEmail: string; verificationStatus: string }>
  > {
    let response = await gmailAxios.get(
      `users/${this.userPath}/settings/forwardingAddresses`,
      {
        headers: this.headers()
      }
    );
    return response.data.forwardingAddresses || [];
  }

  async getSendAs(): Promise<
    Array<{
      sendAsEmail: string;
      displayName: string;
      replyToAddress?: string;
      signature?: string;
      isPrimary?: boolean;
      isDefault?: boolean;
    }>
  > {
    let response = await gmailAxios.get(`users/${this.userPath}/settings/sendAs`, {
      headers: this.headers()
    });
    return response.data.sendAs || [];
  }

  async updateSendAs(
    sendAsEmail: string,
    params: {
      displayName?: string;
      replyToAddress?: string;
      signature?: string;
    }
  ): Promise<any> {
    let response = await gmailAxios.patch(
      `users/${this.userPath}/settings/sendAs/${safeSegment(sendAsEmail, 'send-as email')}`,
      params,
      {
        headers: this.headers()
      }
    );
    return response.data;
  }

  async getAutoForwarding(): Promise<AutoForwardingSettings> {
    let response = await gmailAxios.get(`users/${this.userPath}/settings/autoForwarding`, {
      headers: this.headers()
    });
    return response.data;
  }
}

// ── Helpers ──

export let extractHeader = (message: GmailMessage, headerName: string): string | undefined => {
  let header = message.payload?.headers?.find(
    (h: MessageHeader) => h.name.toLowerCase() === headerName.toLowerCase()
  );
  return header?.value;
};

// Gmail returns text part bytes in the charset the part declares; decode with it,
// falling back to UTF-8 when the charset is missing or unknown.
let decodePartText = (part: MessagePart, data: string) => {
  let contentType = part.headers?.find(header => header.name.toLowerCase() === 'content-type');
  let charset = contentType?.value.match(/charset="?([^";\s]+)"?/i)?.[1];
  let bytes = Buffer.from(data, 'base64url');
  try {
    return new TextDecoder(charset ?? 'utf-8').decode(bytes);
  } catch {
    return new TextDecoder('utf-8').decode(bytes);
  }
};

export let extractBody = (payload?: MessagePart): { text?: string; html?: string } => {
  let result: { text?: string; html?: string } = {};

  if (!payload) {
    return result;
  }

  if (payload.mimeType === 'text/plain' && payload.body?.data) {
    result.text = decodePartText(payload, payload.body.data);
  } else if (payload.mimeType === 'text/html' && payload.body?.data) {
    result.html = decodePartText(payload, payload.body.data);
  }

  if (payload.parts) {
    for (let part of payload.parts) {
      let partBody = extractBody(part);
      if (partBody.text && !result.text) result.text = partBody.text;
      if (partBody.html && !result.html) result.html = partBody.html;
    }
  }

  return result;
};

export let extractAttachments = (
  payload?: MessagePart
): Array<{
  attachmentId: string;
  filename: string;
  mimeType: string;
  size: number;
}> => {
  let attachments: Array<{
    attachmentId: string;
    filename: string;
    mimeType: string;
    size: number;
  }> = [];

  if (!payload) {
    return attachments;
  }

  if (payload.filename && payload.body?.attachmentId) {
    attachments.push({
      attachmentId: payload.body.attachmentId,
      filename: payload.filename,
      mimeType: payload.mimeType,
      size: payload.body.size
    });
  }

  if (payload.parts) {
    for (let part of payload.parts) {
      attachments.push(...extractAttachments(part));
    }
  }

  return attachments;
};

export let parseMessage = (message: GmailMessage) => {
  let body = extractBody(message.payload);
  let attachments = extractAttachments(message.payload);

  return {
    messageId: message.id,
    threadId: message.threadId,
    labelIds: message.labelIds || [],
    snippet: message.snippet,
    historyId: message.historyId,
    internalDate: message.internalDate,
    sizeEstimate: message.sizeEstimate,
    from: extractHeader(message, 'From'),
    to: extractHeader(message, 'To'),
    cc: extractHeader(message, 'Cc'),
    bcc: extractHeader(message, 'Bcc'),
    subject: extractHeader(message, 'Subject'),
    date: extractHeader(message, 'Date'),
    mimeMessageId: extractHeader(message, 'Message-ID'),
    bodyText: body.text,
    bodyHtml: body.html,
    attachments
  };
};
