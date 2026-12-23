import { createApiServiceError, createAxios, isApiErrorRecord } from 'slates';
import type {
  Attachment,
  Attendee,
  Calendar,
  CalendarEvent,
  ChecklistItem,
  Contact,
  ContactFolder,
  DateTimeTimeZone,
  GraphListResponse,
  ItemBody,
  Location,
  MailFolder,
  MeetingTimeSuggestion,
  Message,
  PatternedRecurrence,
  Recipient,
  Subscription,
  TodoTask,
  TodoTaskList,
  UserProfile
} from './types';

const quoteMessageSearch = (search: string) =>
  `"${search.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

let hasControlChars = (value: string) => {
  for (let i = 0; i < value.length; i++) {
    let code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
};

let safeSegment = (value: string) => {
  if (
    typeof value !== 'string' ||
    value === '' ||
    value === '.' ||
    value === '..' ||
    /[/\\]/.test(value) ||
    hasControlChars(value)
  ) {
    throw createApiServiceError('Invalid path segment.', {
      reason: 'outlook_invalid_path_segment'
    });
  }
  return encodeURIComponent(value);
};

export interface AttachmentFile {
  name: string;
  contentType?: string;
  bytes: Buffer;
}

let toFileAttachment = (file: AttachmentFile) => ({
  '@odata.type': '#microsoft.graph.fileAttachment',
  name: file.name,
  contentType: file.contentType,
  contentBytes: file.bytes.toString('base64')
});

let GRAPH_BASE_URL = 'https://graph.microsoft.com/v1.0';
let ATTACHMENT_FIELDS = 'id,name,contentType,size,isInline';
let DIRECT_ATTACHMENT_LIMIT = 3_000_000;
let UPLOAD_CHUNK_BYTES = 3 * 1024 * 1024;
let UPLOAD_HOSTS = ['outlook.office.com', 'outlook.office365.com'];

export class Client {
  private axios;

  constructor(private readonly config: { token: string }) {
    this.axios = createAxios({
      baseURL: GRAPH_BASE_URL,
      allowAbsoluteUrls: false,
      headers: {
        Authorization: `Bearer ${config.token}`,
        'Content-Type': 'application/json'
      }
    });
  }

  // ─── User Profile ─────────────────────────────────────────────────

  async getMyProfile(): Promise<UserProfile> {
    let response = await this.axios.get('/me');
    return response.data;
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
        reason: 'outlook_inbox_request_failed'
      });
    }
    let body: unknown = await response.json().catch(() => undefined);
    if (!response.ok) {
      let code =
        isApiErrorRecord(body) && isApiErrorRecord(body.error) ? body.error.code : null;
      throw createApiServiceError('Microsoft Graph could not read Inbox changes.', {
        reason: 'outlook_inbox_request_failed',
        upstreamStatus: response.status,
        upstreamCode:
          typeof code === 'string' && code.toLowerCase() === 'syncstatenotfound'
            ? 'syncstatenotfound'
            : undefined
      });
    }
    return body;
  }

  // ─── Messages ──────────────────────────────────────────────────────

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
      ? `/me/mailFolders/${safeSegment(params.folderId)}/messages`
      : '/me/messages';

    let queryParams: Record<string, string> = {};
    if (params?.top) queryParams.$top = String(params.top);
    if (params?.skip) queryParams.$skip = String(params.skip);
    if (params?.filter) queryParams.$filter = params.filter;
    // Microsoft Graph controls message search ordering by sent date, so do not
    // send a caller-provided $orderby with $search.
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

  async getMessage(
    messageId: string,
    options: { select?: string[]; includeAttachments?: boolean } = {}
  ): Promise<Message> {
    let queryParams: Record<string, string> = {};
    if (options.select?.length) queryParams.$select = options.select.join(',');
    if (options.includeAttachments) {
      queryParams.$expand = `attachments($select=${ATTACHMENT_FIELDS})`;
    }
    let response = await this.axios.get(`/me/messages/${safeSegment(messageId)}`, {
      params: queryParams
    });
    return response.data;
  }

  async sendMessage(message: {
    subject: string;
    body: ItemBody;
    toRecipients: Recipient[];
    ccRecipients?: Recipient[];
    bccRecipients?: Recipient[];
    replyTo?: Recipient[];
    importance?: 'low' | 'normal' | 'high';
    attachments?: AttachmentFile[];
    saveToSentItems?: boolean;
  }): Promise<void> {
    let { saveToSentItems, attachments, ...messageProps } = message;

    let messagePayload: any = { ...messageProps };
    if (attachments?.length) {
      messagePayload.attachments = attachments.map(toFileAttachment);
    }

    await this.axios.post('/me/sendMail', {
      message: messagePayload,
      saveToSentItems: saveToSentItems !== false
    });
  }

  async createDraft(message: {
    subject?: string;
    body?: ItemBody;
    toRecipients?: Recipient[];
    ccRecipients?: Recipient[];
    bccRecipients?: Recipient[];
    replyTo?: Recipient[];
    importance?: 'low' | 'normal' | 'high';
  }): Promise<Message> {
    let response = await this.axios.post('/me/messages', message);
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
    let response = await this.axios.patch(`/me/messages/${safeSegment(messageId)}`, updates);
    return response.data;
  }

  async deleteMessage(messageId: string): Promise<void> {
    await this.axios.delete(`/me/messages/${safeSegment(messageId)}`);
  }

  async moveMessage(messageId: string, destinationFolderId: string): Promise<Message> {
    let response = await this.axios.post(`/me/messages/${safeSegment(messageId)}/move`, {
      destinationId: destinationFolderId
    });
    return response.data;
  }

  async replyToMessage(messageId: string, comment: string, replyAll?: boolean): Promise<void> {
    let endpoint = replyAll ? 'replyAll' : 'reply';
    await this.axios.post(`/me/messages/${safeSegment(messageId)}/${endpoint}`, {
      comment
    });
  }

  async forwardMessage(
    messageId: string,
    toRecipients: Recipient[],
    comment?: string
  ): Promise<void> {
    await this.axios.post(`/me/messages/${safeSegment(messageId)}/forward`, {
      comment: comment || '',
      toRecipients
    });
  }

  async sendDraft(messageId: string): Promise<void> {
    await this.axios.post(`/me/messages/${safeSegment(messageId)}/send`);
  }

  // ─── Mail Folders ──────────────────────────────────────────────────

  async listMailFolders(parentFolderId?: string): Promise<GraphListResponse<MailFolder>> {
    let path = parentFolderId
      ? `/me/mailFolders/${safeSegment(parentFolderId)}/childFolders`
      : '/me/mailFolders';
    let response = await this.axios.get(path);
    return response.data;
  }

  async createMailFolder(displayName: string, parentFolderId?: string): Promise<MailFolder> {
    let path = parentFolderId
      ? `/me/mailFolders/${safeSegment(parentFolderId)}/childFolders`
      : '/me/mailFolders';
    let response = await this.axios.post(path, { displayName });
    return response.data;
  }

  // ─── Attachments ───────────────────────────────────────────────────

  async listAttachments(messageId: string): Promise<GraphListResponse<Attachment>> {
    let response = await this.axios.get(`/me/messages/${safeSegment(messageId)}/attachments`, {
      params: { $select: ATTACHMENT_FIELDS }
    });
    return response.data;
  }

  async getAttachment(messageId: string, attachmentId: string): Promise<Attachment> {
    let response = await this.axios.get(
      `/me/messages/${safeSegment(messageId)}/attachments/${safeSegment(attachmentId)}`,
      {
        params: {
          $select: ATTACHMENT_FIELDS,
          $expand: 'microsoft.graph.itemAttachment/item($select=id)'
        }
      }
    );
    return response.data;
  }

  getAttachmentContentUrl(messageId: string, attachmentId: string) {
    return `${GRAPH_BASE_URL}/me/messages/${safeSegment(messageId)}/attachments/${safeSegment(attachmentId)}/$value`;
  }

  async attachFile(messageId: string, file: AttachmentFile): Promise<string | undefined> {
    let path = `/me/messages/${safeSegment(messageId)}/attachments`;
    if (file.bytes.length < DIRECT_ATTACHMENT_LIMIT) {
      let response = await this.axios.post(path, toFileAttachment(file));
      return response.data.id;
    }

    let response = await this.axios.post(`${path}/createUploadSession`, {
      AttachmentItem: {
        attachmentType: 'file',
        name: file.name,
        size: file.bytes.length,
        contentType: file.contentType
      }
    });
    return await this.uploadInChunks(response.data.uploadUrl, file);
  }

  private async uploadInChunks(uploadUrl: string, file: AttachmentFile) {
    let failed = (upstreamStatus?: number) =>
      createApiServiceError(`Outlook could not finish uploading "${file.name}". Try again.`, {
        reason: 'outlook_attachment_upload_failed',
        upstreamStatus
      });

    let url = URL.canParse(uploadUrl) ? new URL(uploadUrl) : undefined;
    if (
      url?.protocol !== 'https:' ||
      !UPLOAD_HOSTS.includes(url.host) ||
      url.username ||
      url.password
    ) {
      throw failed();
    }

    let total = file.bytes.length;
    let location: string | null = null;
    for (let start = 0; start < total; start += UPLOAD_CHUNK_BYTES) {
      let chunk = file.bytes.subarray(start, start + UPLOAD_CHUNK_BYTES);
      // The upload URL is itself a credential, so it must stay out of generic HTTP tracing.
      let response = await fetch(url, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/octet-stream',
          'Content-Range': `bytes ${start}-${start + chunk.length - 1}/${total}`
        },
        body: new Uint8Array(chunk),
        redirect: 'error',
        signal: AbortSignal.timeout(60_000)
      }).catch(() => undefined);
      let isLast = start + chunk.length === total;
      if (!response?.ok || (isLast && response.status !== 201)) {
        throw failed(response?.status);
      }
      location = response.headers.get('location');
    }

    let id = /\/attachments\('([^']+)'\)/i.exec(location ?? '')?.[1];
    return id ? decodeURIComponent(id) : undefined;
  }

  // ─── Calendar Events ──────────────────────────────────────────────

  async listEvents(params?: {
    calendarId?: string;
    top?: number;
    skip?: number;
    filter?: string;
    orderby?: string;
    select?: string[];
    startDateTime?: string;
    endDateTime?: string;
  }): Promise<GraphListResponse<CalendarEvent>> {
    let basePath: string;
    let queryParams: Record<string, string> = {};

    if (params?.startDateTime && params?.endDateTime) {
      basePath = params?.calendarId
        ? `/me/calendars/${safeSegment(params.calendarId)}/calendarView`
        : '/me/calendarView';
      queryParams.startDateTime = params.startDateTime;
      queryParams.endDateTime = params.endDateTime;
    } else {
      basePath = params?.calendarId
        ? `/me/calendars/${safeSegment(params.calendarId)}/events`
        : '/me/events';
    }

    if (params?.top) queryParams.$top = String(params.top);
    if (params?.skip) queryParams.$skip = String(params.skip);
    if (params?.filter) queryParams.$filter = params.filter;
    if (params?.orderby) queryParams.$orderby = params.orderby;
    if (params?.select?.length) queryParams.$select = params.select.join(',');

    let response = await this.axios.get(basePath, { params: queryParams });
    return response.data;
  }

  async getEvent(eventId: string, select?: string[]): Promise<CalendarEvent> {
    let queryParams: Record<string, string> = {};
    if (select?.length) queryParams.$select = select.join(',');
    let response = await this.axios.get(`/me/events/${safeSegment(eventId)}`, {
      params: queryParams
    });
    return response.data;
  }

  async createEvent(event: {
    subject: string;
    body?: ItemBody;
    start: DateTimeTimeZone;
    end: DateTimeTimeZone;
    location?: Location;
    attendees?: Attendee[];
    isAllDay?: boolean;
    isOnlineMeeting?: boolean;
    onlineMeetingProvider?: string;
    recurrence?: PatternedRecurrence;
    reminderMinutesBeforeStart?: number;
    showAs?: string;
    importance?: string;
    sensitivity?: string;
    categories?: string[];
    calendarId?: string;
  }): Promise<CalendarEvent> {
    let { calendarId, ...eventData } = event;
    let path = calendarId ? `/me/calendars/${safeSegment(calendarId)}/events` : '/me/events';
    let response = await this.axios.post(path, eventData);
    return response.data;
  }

  async updateEvent(
    eventId: string,
    updates: {
      subject?: string;
      body?: ItemBody;
      start?: DateTimeTimeZone;
      end?: DateTimeTimeZone;
      location?: Location;
      attendees?: Attendee[];
      isAllDay?: boolean;
      isOnlineMeeting?: boolean;
      recurrence?: PatternedRecurrence;
      reminderMinutesBeforeStart?: number;
      showAs?: string;
      importance?: string;
      sensitivity?: string;
      categories?: string[];
    }
  ): Promise<CalendarEvent> {
    let response = await this.axios.patch(`/me/events/${safeSegment(eventId)}`, updates);
    return response.data;
  }

  async deleteEvent(eventId: string): Promise<void> {
    await this.axios.delete(`/me/events/${safeSegment(eventId)}`);
  }

  async respondToEvent(
    eventId: string,
    response: 'accept' | 'tentativelyAccept' | 'decline',
    comment?: string,
    sendResponse?: boolean
  ): Promise<void> {
    await this.axios.post(`/me/events/${safeSegment(eventId)}/${response}`, {
      comment: comment || '',
      sendResponse: sendResponse !== false
    });
  }

  async findMeetingTimes(params: {
    attendees?: { emailAddress: { address: string; name?: string }; type?: string }[];
    timeConstraint: {
      activityDomain?: string;
      timeslots: { start: DateTimeTimeZone; end: DateTimeTimeZone }[];
    };
    meetingDuration?: string;
    maxCandidates?: number;
    isOrganizerOptional?: boolean;
    minimumAttendeePercentage?: number;
    preferTimezone?: string;
  }): Promise<{
    meetingTimeSuggestions: MeetingTimeSuggestion[];
    emptySuggestionsReason?: string;
  }> {
    let { preferTimezone, ...body } = params;
    let headers: Record<string, string> = {};

    if (preferTimezone) {
      headers.Prefer = `outlook.timezone="${preferTimezone}"`;
    }

    let response = await this.axios.post('/me/findMeetingTimes', body, { headers });
    return response.data;
  }

  // ─── Calendars ─────────────────────────────────────────────────────

  async listCalendars(): Promise<GraphListResponse<Calendar>> {
    let response = await this.axios.get('/me/calendars');
    return response.data;
  }

  async getCalendar(calendarId: string): Promise<Calendar> {
    let response = await this.axios.get(`/me/calendars/${safeSegment(calendarId)}`);
    return response.data;
  }

  async createCalendar(name: string, color?: string): Promise<Calendar> {
    let response = await this.axios.post('/me/calendars', { name, color });
    return response.data;
  }

  async deleteCalendar(calendarId: string): Promise<void> {
    await this.axios.delete(`/me/calendars/${safeSegment(calendarId)}`);
  }

  // ─── Contacts ──────────────────────────────────────────────────────

  async listContacts(params?: {
    folderId?: string;
    top?: number;
    skip?: number;
    filter?: string;
    orderby?: string;
    select?: string[];
    search?: string;
  }): Promise<GraphListResponse<Contact>> {
    let basePath = params?.folderId
      ? `/me/contactFolders/${safeSegment(params.folderId)}/contacts`
      : '/me/contacts';

    let queryParams: Record<string, string> = {};
    if (params?.top) queryParams.$top = String(params.top);
    if (params?.skip) queryParams.$skip = String(params.skip);
    if (params?.filter) queryParams.$filter = params.filter;
    if (params?.orderby && !params.search) queryParams.$orderby = params.orderby;
    if (params?.select?.length) queryParams.$select = params.select.join(',');
    if (params?.search) queryParams.$search = `"${params.search}"`;

    let headers: Record<string, string> = {};
    if (params?.search) {
      headers.ConsistencyLevel = 'eventual';
    }

    let response = await this.axios.get(basePath, { params: queryParams, headers });
    return response.data;
  }

  async getContact(contactId: string, select?: string[]): Promise<Contact> {
    let queryParams: Record<string, string> = {};
    if (select?.length) queryParams.$select = select.join(',');
    let response = await this.axios.get(`/me/contacts/${safeSegment(contactId)}`, {
      params: queryParams
    });
    return response.data;
  }

  async createContact(contact: {
    givenName?: string;
    surname?: string;
    displayName?: string;
    emailAddresses?: { address: string; name?: string }[];
    businessPhones?: string[];
    homePhones?: string[];
    mobilePhone?: string;
    jobTitle?: string;
    companyName?: string;
    department?: string;
    businessAddress?: {
      street?: string;
      city?: string;
      state?: string;
      countryOrRegion?: string;
      postalCode?: string;
    };
    homeAddress?: {
      street?: string;
      city?: string;
      state?: string;
      countryOrRegion?: string;
      postalCode?: string;
    };
    birthday?: string;
    personalNotes?: string;
    categories?: string[];
    folderId?: string;
  }): Promise<Contact> {
    let { folderId, ...contactData } = contact;
    let path = folderId
      ? `/me/contactFolders/${safeSegment(folderId)}/contacts`
      : '/me/contacts';
    let response = await this.axios.post(path, contactData);
    return response.data;
  }

  async updateContact(
    contactId: string,
    updates: {
      givenName?: string;
      surname?: string;
      displayName?: string;
      emailAddresses?: { address: string; name?: string }[];
      businessPhones?: string[];
      homePhones?: string[];
      mobilePhone?: string;
      jobTitle?: string;
      companyName?: string;
      department?: string;
      businessAddress?: {
        street?: string;
        city?: string;
        state?: string;
        countryOrRegion?: string;
        postalCode?: string;
      };
      homeAddress?: {
        street?: string;
        city?: string;
        state?: string;
        countryOrRegion?: string;
        postalCode?: string;
      };
      birthday?: string;
      personalNotes?: string;
      categories?: string[];
    }
  ): Promise<Contact> {
    let response = await this.axios.patch(`/me/contacts/${safeSegment(contactId)}`, updates);
    return response.data;
  }

  async deleteContact(contactId: string): Promise<void> {
    await this.axios.delete(`/me/contacts/${safeSegment(contactId)}`);
  }

  async listContactFolders(): Promise<GraphListResponse<ContactFolder>> {
    let response = await this.axios.get('/me/contactFolders');
    return response.data;
  }

  async createContactFolder(
    displayName: string,
    parentFolderId?: string
  ): Promise<ContactFolder> {
    let path = parentFolderId
      ? `/me/contactFolders/${safeSegment(parentFolderId)}/childFolders`
      : '/me/contactFolders';
    let response = await this.axios.post(path, { displayName });
    return response.data;
  }

  // ─── Tasks (To Do) ────────────────────────────────────────────────

  async listTaskLists(): Promise<GraphListResponse<TodoTaskList>> {
    let response = await this.axios.get('/me/todo/lists');
    return response.data;
  }

  async getTaskList(listId: string): Promise<TodoTaskList> {
    let response = await this.axios.get(`/me/todo/lists/${safeSegment(listId)}`);
    return response.data;
  }

  async createTaskList(displayName: string): Promise<TodoTaskList> {
    let response = await this.axios.post('/me/todo/lists', { displayName });
    return response.data;
  }

  async updateTaskList(listId: string, displayName: string): Promise<TodoTaskList> {
    let response = await this.axios.patch(`/me/todo/lists/${safeSegment(listId)}`, {
      displayName
    });
    return response.data;
  }

  async deleteTaskList(listId: string): Promise<void> {
    await this.axios.delete(`/me/todo/lists/${safeSegment(listId)}`);
  }

  async listTasks(
    listId: string,
    params?: {
      top?: number;
      skip?: number;
      filter?: string;
      orderby?: string;
    }
  ): Promise<GraphListResponse<TodoTask>> {
    let queryParams: Record<string, string> = {};
    if (params?.top) queryParams.$top = String(params.top);
    if (params?.skip) queryParams.$skip = String(params.skip);
    if (params?.filter) queryParams.$filter = params.filter;
    if (params?.orderby) queryParams.$orderby = params.orderby;

    let response = await this.axios.get(`/me/todo/lists/${safeSegment(listId)}/tasks`, {
      params: queryParams
    });
    return response.data;
  }

  async getTask(listId: string, taskId: string): Promise<TodoTask> {
    let response = await this.axios.get(
      `/me/todo/lists/${safeSegment(listId)}/tasks/${safeSegment(taskId)}`
    );
    return response.data;
  }

  async createTask(
    listId: string,
    task: {
      title: string;
      body?: ItemBody;
      importance?: 'low' | 'normal' | 'high';
      status?: 'notStarted' | 'inProgress' | 'completed' | 'waitingOnOthers' | 'deferred';
      dueDateTime?: DateTimeTimeZone;
      reminderDateTime?: DateTimeTimeZone;
      isReminderOn?: boolean;
      categories?: string[];
      recurrence?: PatternedRecurrence;
    }
  ): Promise<TodoTask> {
    let response = await this.axios.post(`/me/todo/lists/${safeSegment(listId)}/tasks`, task);
    return response.data;
  }

  async updateTask(
    listId: string,
    taskId: string,
    updates: {
      title?: string;
      body?: ItemBody;
      importance?: 'low' | 'normal' | 'high';
      status?: 'notStarted' | 'inProgress' | 'completed' | 'waitingOnOthers' | 'deferred';
      dueDateTime?: DateTimeTimeZone | null;
      reminderDateTime?: DateTimeTimeZone | null;
      isReminderOn?: boolean;
      categories?: string[];
      recurrence?: PatternedRecurrence | null;
    }
  ): Promise<TodoTask> {
    let response = await this.axios.patch(
      `/me/todo/lists/${safeSegment(listId)}/tasks/${safeSegment(taskId)}`,
      updates
    );
    return response.data;
  }

  async deleteTask(listId: string, taskId: string): Promise<void> {
    await this.axios.delete(
      `/me/todo/lists/${safeSegment(listId)}/tasks/${safeSegment(taskId)}`
    );
  }

  async listChecklistItems(
    listId: string,
    taskId: string
  ): Promise<GraphListResponse<ChecklistItem>> {
    let response = await this.axios.get(
      `/me/todo/lists/${safeSegment(listId)}/tasks/${safeSegment(taskId)}/checklistItems`
    );
    return response.data;
  }

  async createChecklistItem(
    listId: string,
    taskId: string,
    displayName: string
  ): Promise<ChecklistItem> {
    let response = await this.axios.post(
      `/me/todo/lists/${safeSegment(listId)}/tasks/${safeSegment(taskId)}/checklistItems`,
      { displayName }
    );
    return response.data;
  }

  async updateChecklistItem(
    listId: string,
    taskId: string,
    checklistItemId: string,
    updates: {
      displayName?: string;
      isChecked?: boolean;
    }
  ): Promise<ChecklistItem> {
    let response = await this.axios.patch(
      `/me/todo/lists/${safeSegment(listId)}/tasks/${safeSegment(taskId)}/checklistItems/${safeSegment(checklistItemId)}`,
      updates
    );
    return response.data;
  }

  async deleteChecklistItem(
    listId: string,
    taskId: string,
    checklistItemId: string
  ): Promise<void> {
    await this.axios.delete(
      `/me/todo/lists/${safeSegment(listId)}/tasks/${safeSegment(taskId)}/checklistItems/${safeSegment(checklistItemId)}`
    );
  }

  // ─── Subscriptions (Webhooks) ──────────────────────────────────────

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

  async updateSubscription(
    subscriptionId: string,
    expirationDateTime: string
  ): Promise<Subscription> {
    let response = await this.axios.patch(`/subscriptions/${safeSegment(subscriptionId)}`, {
      expirationDateTime
    });
    return response.data;
  }

  async deleteSubscription(subscriptionId: string): Promise<void> {
    await this.axios.delete(`/subscriptions/${safeSegment(subscriptionId)}`);
  }

  async getSubscription(subscriptionId: string): Promise<Subscription> {
    let response = await this.axios.get(`/subscriptions/${safeSegment(subscriptionId)}`);
    return response.data;
  }
}
