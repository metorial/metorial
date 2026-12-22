import {
  buildApiServiceError,
  collectApiErrorDetails,
  createApiServiceError,
  createAuthenticatedAxios,
  isApiErrorRecord
} from 'slates';

const MAX_PAGES = 50;

const invalidResponse = () =>
  createApiServiceError('Heyy returned an invalid API response. Please try again.', {
    reason: 'heyy_invalid_response'
  });

export interface SearchBody {
  query?: string;
  search?: string;
  sortBy?: string;
  pagination?: { page: number; limit: number };
}

export interface ContactWrite {
  firstName?: string | null;
  lastName?: string | null;
  email?: string | null;
  phoneNumber?: string | null;
  labels?: Array<{ id: string }>;
  attributes?: Array<{ id: string; value: string | number | string[] }>;
}

// Encoding leaves "." and "..", which would change the request path.
const pathId = (value: string) => {
  if (value === '' || value === '.' || value === '..') {
    throw createApiServiceError(`Invalid Heyy ID: "${value}".`);
  }
  return encodeURIComponent(value);
};

export class Client {
  private axios: ReturnType<typeof createAuthenticatedAxios>;

  constructor(config: { token: string }) {
    this.axios = createAuthenticatedAxios({
      baseURL: 'https://api.heyy.io/v3',
      authHeader: { value: `Bearer ${config.token}` },
      errorMapping: {
        mapAxiosError: (error, inferred) => {
          let body = error.response?.data;
          if (!isApiErrorRecord(body) || !isApiErrorRecord(body.error)) return;

          let details: string[] = [];
          collectApiErrorDetails(body.error, details, {
            detailKeys: ['messageKey', 'message']
          });
          if (isApiErrorRecord(body.error.invalidParams)) {
            for (let [field, detail] of Object.entries(body.error.invalidParams)) {
              if (isApiErrorRecord(detail) && typeof detail.message === 'string') {
                details.push(`${field}: ${detail.message}`);
              }
            }
          }

          return {
            message: details.length ? details.join(' - ') : inferred.message,
            upstream: {
              ...inferred.upstream,
              code:
                typeof body.error.messageKey === 'string'
                  ? body.error.messageKey
                  : inferred.upstream?.code
            }
          };
        }
      },
      errorAdapter: error =>
        buildApiServiceError(error, {
          providerLabel: 'Heyy',
          reason: 'heyy_api_error',
          extractStatus: (error, response) => {
            if (!isApiErrorRecord(error) || !isApiErrorRecord(error.data)) {
              return response?.status;
            }
            let upstream = error.data.upstream;
            return isApiErrorRecord(upstream) && typeof upstream.status === 'number'
              ? upstream.status
              : response?.status;
          },
          extractUpstreamCode: error => {
            if (!isApiErrorRecord(error) || !isApiErrorRecord(error.data)) return;
            let upstream = error.data.upstream;
            return isApiErrorRecord(upstream) && typeof upstream.code === 'string'
              ? upstream.code
              : undefined;
          }
        })
    });

    this.axios.interceptors.response.use(response => {
      let body = response.data;
      if (isApiErrorRecord(body) && body.success === false) {
        throw buildApiServiceError(
          { response },
          {
            providerLabel: 'Heyy',
            reason: 'heyy_api_error',
            detailKeys: ['messageKey', 'message'],
            nestedKeys: ['error']
          }
        );
      }
      // Triggering an automation is the one call that returns no data.
      let isAcknowledgement =
        isApiErrorRecord(body) &&
        body.success === true &&
        response.config.url?.endsWith('/trigger');
      if (
        !isAcknowledgement &&
        (!isApiErrorRecord(body) || !('data' in body) || body.data == null)
      ) {
        throw createApiServiceError(
          'Heyy returned an invalid API response. Please try again.',
          {
            reason: 'heyy_invalid_response'
          }
        );
      }
      return response;
    });
  }

  async getWorkspace() {
    let response = await this.axios.get('/workspace');
    return response.data.data;
  }

  // === Contacts ===

  async createContact(data: ContactWrite) {
    let response = await this.axios.post('/contacts', data);
    return response.data.data;
  }

  async getContact(contactId: string) {
    let response = await this.axios.get(`/contacts/${pathId(contactId)}`);
    return response.data.data;
  }

  async searchContacts(body: SearchBody) {
    return this.search('/contacts/search', body);
  }

  async updateContact(
    contactId: string,
    data: Pick<ContactWrite, 'firstName' | 'lastName' | 'attributes'>
  ) {
    let response = await this.axios.put(`/contacts/${pathId(contactId)}`, data);
    return response.data.data;
  }

  async addContactLabels(contactId: string, labelIds: string[]) {
    let response = await this.axios.post(`/contacts/${pathId(contactId)}/labels`, {
      labels: labelIds.map(id => ({ id }))
    });
    return response.data.data;
  }

  async removeContactLabels(contactId: string, labelIds: string[]) {
    let response = await this.axios.delete(`/contacts/${pathId(contactId)}/labels`, {
      data: { labels: labelIds.map(id => ({ id })) }
    });
    return response.data.data;
  }

  async deleteContact(contactId: string) {
    let response = await this.axios.delete(`/contacts/${pathId(contactId)}`);
    return response.data.data;
  }

  async listLabels() {
    return this.searchAll('/labels/search');
  }

  async listAttributes() {
    return this.searchAll('/attributes/search');
  }

  // === Channels ===

  async searchChannels(page: number) {
    return this.search('/channels/search', { pagination: { page, limit: 100 } });
  }

  async listChannels() {
    return this.searchAll('/channels/search');
  }

  // === Webhooks ===

  async createApiWebhook(url: string, channelId: string) {
    let response = await this.axios.post('/api_webhooks', {
      url,
      events: [{ type: 'message.received', scopes: [{ type: 'channel', ids: [channelId] }] }]
    });
    return response.data.data;
  }

  async searchApiWebhooks(page: number) {
    return this.search('/api_webhooks/search', { pagination: { page, limit: 100 } });
  }

  async deleteApiWebhook(webhookId: string) {
    await this.axios.delete(`/api_webhooks/${pathId(webhookId)}`);
  }

  // === Messaging ===

  async sendMessage(data: {
    chat: { channelId: string; phoneNumber: string };
    body?: string;
    attachments?: Array<{ type: string; fileId: string }>;
    scheduledAt?: string;
  }) {
    let response = await this.axios.post('/messages/send', data);
    return response.data.data;
  }

  async sendTemplateMessage(data: {
    chat: { channelId: string; phoneNumber: string };
    messageTemplate: {
      id: string;
      variables?: Record<string, string>;
      attachments?: Array<{ id: string; fileId: string }>;
    };
    scheduledAt?: string;
  }) {
    let response = await this.axios.post('/messages/send_template', data);
    return response.data.data;
  }

  async getMessageTemplate(messageTemplateId: string) {
    let response = await this.axios.get(`/message_templates/${pathId(messageTemplateId)}`);
    return response.data.data;
  }

  async listMessageTemplates() {
    return this.searchAll('/message_templates/search');
  }

  // === Campaigns ===

  async createCampaign(data: {
    name: string;
    automationId: string;
    variables?: Record<string, string>;
    scheduledAt?: string;
    recurrence?: { rules: string[] };
  }) {
    let response = await this.axios.post('/campaigns', data);
    return response.data.data;
  }

  async listCampaigns() {
    return this.searchAll('/campaigns/search');
  }

  async startCampaign(campaignId: string, data: { variables?: Record<string, string> }) {
    let response = await this.axios.post(`/campaigns/${pathId(campaignId)}/start`, data);
    return response.data.data;
  }

  async addCampaignRecipients(campaignId: string, contactIds: string[]) {
    let response = await this.axios.post(`/campaigns/${pathId(campaignId)}/recipients`, {
      contactIds
    });
    return response.data.data;
  }

  // === Chats ===

  async getChatById(chatId: string) {
    let response = await this.axios.get(`/chats/${pathId(chatId)}`);
    return response.data.data;
  }

  async searchChats(body: SearchBody) {
    return this.search('/chats/search', body);
  }

  async chatAction(
    chatId: string,
    action: 'status' | 'mark_as_read' | 'mark_as_unread' | 'assign_user' | 'assign_team',
    data?: Record<string, string | null>
  ) {
    let response = await this.axios.post(`/chats/${pathId(chatId)}/${action}`, data);
    return response.data.data;
  }

  // === Automations ===

  async listAutomations(query?: string) {
    return this.searchAll('/automations/search', { query });
  }

  async triggerAutomation(
    automationId: string,
    data: { contactId: string; variables?: Record<string, string>; scheduledAt?: string }
  ) {
    await this.axios.post(`/automations/${pathId(automationId)}/trigger`, data);
  }

  // === Search ===

  private async search(path: string, body: SearchBody) {
    let response = await this.axios.post(path, body);
    let { data, pagination } = response.data;
    if (!Array.isArray(data)) throw invalidResponse();
    return { data: data as any[], pagination: pagination as { total?: number } | undefined };
  }

  private async searchAll(path: string, body: SearchBody = {}) {
    let results: any[] = [];
    for (let page = 0; page < MAX_PAGES; page++) {
      let { data, pagination } = await this.search(path, {
        ...body,
        pagination: { page, limit: 100 }
      });
      results.push(...data);
      if (typeof pagination?.total !== 'number') throw invalidResponse();
      if (data.length === 0 || (page + 1) * 100 >= pagination.total) return results;
    }
    throw createApiServiceError(
      `Heyy returned more than ${MAX_PAGES * 100} records, which is too many to read at once.`,
      { reason: 'heyy_result_limit' }
    );
  }
}
