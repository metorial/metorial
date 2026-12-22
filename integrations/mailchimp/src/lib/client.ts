import { createAxios } from '@slates/provider';
import { mailchimpApiError, mailchimpServiceError } from './errors';

let safeSegment = (value: string | number) => {
  let segment = String(value);
  if (
    !segment ||
    segment === '.' ||
    segment === '..' ||
    /[/\\]/.test(segment) ||
    /\p{Cc}/u.test(segment)
  ) {
    throw mailchimpServiceError(`Invalid path segment: ${JSON.stringify(segment)}`);
  }
  return encodeURIComponent(segment);
};

export class MailchimpClient {
  private token: string;
  private serverPrefix: string;
  private axios: ReturnType<typeof createAxios>;

  constructor(config: { token: string; serverPrefix: string }) {
    this.token = config.token;
    this.serverPrefix = config.serverPrefix;

    if (!this.token?.trim()) {
      throw mailchimpServiceError('Mailchimp authentication token is required.');
    }

    if (!this.serverPrefix?.trim()) {
      throw mailchimpServiceError('Mailchimp data center prefix is required.');
    }

    if (!/^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/i.test(this.serverPrefix)) {
      throw mailchimpServiceError('Mailchimp data center prefix is invalid.');
    }

    this.axios = createAxios({
      baseURL: `https://${this.serverPrefix}.api.mailchimp.com/3.0`
    });

    this.axios.interceptors.response.use(
      response => response,
      error => {
        throw mailchimpApiError(error);
      }
    );
  }

  private get headers() {
    return {
      Authorization: `Bearer ${this.token}`,
      'Content-Type': 'application/json'
    };
  }

  // ─── Account ────────────────────────────────────────────────

  async getAccountInfo() {
    let response = await this.axios.get('/', { headers: this.headers });
    return response.data;
  }

  async ping() {
    let response = await this.axios.get('/ping', { headers: this.headers });
    return response.data;
  }

  // ─── Lists (Audiences) ─────────────────────────────────────

  async getLists(params?: { count?: number; offset?: number; fields?: string }) {
    let response = await this.axios.get('/lists', {
      headers: this.headers,
      params: {
        count: params?.count ?? 100,
        offset: params?.offset ?? 0,
        fields: params?.fields
      }
    });
    return response.data;
  }

  async getList(listId: string) {
    let response = await this.axios.get(`/lists/${safeSegment(listId)}`, {
      headers: this.headers
    });
    return response.data;
  }

  async createList(data: Record<string, any>) {
    let response = await this.axios.post('/lists', data, { headers: this.headers });
    return response.data;
  }

  async updateList(listId: string, data: Record<string, any>) {
    let response = await this.axios.patch(`/lists/${safeSegment(listId)}`, data, {
      headers: this.headers
    });
    return response.data;
  }

  async deleteList(listId: string) {
    await this.axios.delete(`/lists/${safeSegment(listId)}`, { headers: this.headers });
  }

  // ─── Members ────────────────────────────────────────────────

  async getMembers(
    listId: string,
    params?: { count?: number; offset?: number; status?: string; sinceLastChanged?: string }
  ) {
    let response = await this.axios.get(`/lists/${safeSegment(listId)}/members`, {
      headers: this.headers,
      params: {
        count: params?.count ?? 100,
        offset: params?.offset ?? 0,
        ...(params?.status ? { status: params.status } : {}),
        ...(params?.sinceLastChanged ? { since_last_changed: params.sinceLastChanged } : {})
      }
    });
    return response.data;
  }

  async getAudienceSubscriptionMembers(
    listId: string,
    params: {
      count: number;
      offset: number;
      since: string;
      filter:
        | { kind: 'opt_in'; before: string }
        | { kind: 'unsubscribe'; changedAfter: string; changedBefore: string };
    }
  ): Promise<unknown> {
    let response = await this.axios.get(`/lists/${safeSegment(listId)}/members`, {
      headers: this.headers,
      params: {
        count: params.count,
        offset: params.offset,
        fields:
          'list_id,total_items,members.list_id,members.id,members.contact_id,members.email_address,members.email_type,members.status,members.timestamp_opt,members.merge_fields' +
          (params.filter.kind === 'unsubscribe' ? ',members.last_changed' : ''),
        ...(params.filter.kind === 'opt_in'
          ? {
              status: 'subscribed',
              since_timestamp_opt: params.since,
              before_timestamp_opt: params.filter.before,
              sort_field: 'timestamp_opt',
              sort_dir: 'ASC'
            }
          : {
              status: 'unsubscribed',
              unsubscribed_since: params.since,
              since_last_changed: params.filter.changedAfter,
              before_last_changed: params.filter.changedBefore
            })
      }
    });
    return response.data;
  }

  async getMemberUnsubscribeActivity(listId: string, memberId: string): Promise<unknown> {
    let response = await this.axios.get(
      `/lists/${safeSegment(listId)}/members/${safeSegment(memberId)}/activity`,
      {
        headers: this.headers,
        params: {
          action: 'unsub',
          fields:
            'list_id,email_id,total_items,activity.action,activity.timestamp,activity.campaign_id'
        }
      }
    );
    return response.data;
  }

  async getMember(listId: string, subscriberHash: string) {
    let response = await this.axios.get(
      `/lists/${safeSegment(listId)}/members/${safeSegment(subscriberHash)}`,
      {
        headers: this.headers
      }
    );
    return response.data;
  }

  async addMember(listId: string, data: Record<string, any>) {
    let response = await this.axios.post(`/lists/${safeSegment(listId)}/members`, data, {
      headers: this.headers
    });
    return response.data;
  }

  async updateMember(listId: string, subscriberHash: string, data: Record<string, any>) {
    let response = await this.axios.patch(
      `/lists/${safeSegment(listId)}/members/${safeSegment(subscriberHash)}`,
      data,
      {
        headers: this.headers
      }
    );
    return response.data;
  }

  async upsertMember(listId: string, subscriberHash: string, data: Record<string, any>) {
    let response = await this.axios.put(
      `/lists/${safeSegment(listId)}/members/${safeSegment(subscriberHash)}`,
      data,
      {
        headers: this.headers
      }
    );
    return response.data;
  }

  async archiveMember(listId: string, subscriberHash: string) {
    await this.axios.delete(
      `/lists/${safeSegment(listId)}/members/${safeSegment(subscriberHash)}`,
      {
        headers: this.headers
      }
    );
  }

  async deleteMemberPermanent(listId: string, subscriberHash: string) {
    await this.axios.post(
      `/lists/${safeSegment(listId)}/members/${safeSegment(subscriberHash)}/actions/delete-permanent`,
      {},
      { headers: this.headers }
    );
  }

  // ─── Tags ───────────────────────────────────────────────────

  async getMemberTags(listId: string, subscriberHash: string) {
    let response = await this.axios.get(
      `/lists/${safeSegment(listId)}/members/${safeSegment(subscriberHash)}/tags`,
      {
        headers: this.headers
      }
    );
    return response.data;
  }

  async updateMemberTags(
    listId: string,
    subscriberHash: string,
    tags: Array<{ name: string; status: 'active' | 'inactive' }>
  ) {
    let response = await this.axios.post(
      `/lists/${safeSegment(listId)}/members/${safeSegment(subscriberHash)}/tags`,
      { tags },
      { headers: this.headers }
    );
    return response.data;
  }

  async searchTags(listId: string, name: string) {
    let response = await this.axios.get(`/lists/${safeSegment(listId)}/tag-search`, {
      headers: this.headers,
      params: { name }
    });
    return response.data;
  }

  // ─── Segments ───────────────────────────────────────────────

  async getSegments(listId: string, params?: { count?: number; offset?: number }) {
    let response = await this.axios.get(`/lists/${safeSegment(listId)}/segments`, {
      headers: this.headers,
      params: { count: params?.count ?? 100, offset: params?.offset ?? 0 }
    });
    return response.data;
  }

  async getSegment(listId: string, segmentId: string) {
    let response = await this.axios.get(
      `/lists/${safeSegment(listId)}/segments/${safeSegment(segmentId)}`,
      {
        headers: this.headers
      }
    );
    return response.data;
  }

  async createSegment(listId: string, data: Record<string, any>) {
    let response = await this.axios.post(`/lists/${safeSegment(listId)}/segments`, data, {
      headers: this.headers
    });
    return response.data;
  }

  async updateSegment(listId: string, segmentId: string, data: Record<string, any>) {
    let response = await this.axios.patch(
      `/lists/${safeSegment(listId)}/segments/${safeSegment(segmentId)}`,
      data,
      {
        headers: this.headers
      }
    );
    return response.data;
  }

  async deleteSegment(listId: string, segmentId: string) {
    await this.axios.delete(
      `/lists/${safeSegment(listId)}/segments/${safeSegment(segmentId)}`,
      {
        headers: this.headers
      }
    );
  }

  // ─── Campaigns ──────────────────────────────────────────────

  async getCampaigns(params?: {
    count?: number;
    offset?: number;
    status?: string;
    type?: string;
    sinceCreateTime?: string;
    sinceSendTime?: string;
  }) {
    let response = await this.axios.get('/campaigns', {
      headers: this.headers,
      params: {
        count: params?.count ?? 100,
        offset: params?.offset ?? 0,
        ...(params?.status ? { status: params.status } : {}),
        ...(params?.type ? { type: params.type } : {}),
        ...(params?.sinceCreateTime ? { since_create_time: params.sinceCreateTime } : {}),
        ...(params?.sinceSendTime ? { since_send_time: params.sinceSendTime } : {})
      }
    });
    return response.data;
  }

  async getCampaign(campaignId: string) {
    let response = await this.axios.get(`/campaigns/${safeSegment(campaignId)}`, {
      headers: this.headers
    });
    return response.data;
  }

  async createCampaign(data: Record<string, any>) {
    let response = await this.axios.post('/campaigns', data, { headers: this.headers });
    return response.data;
  }

  async updateCampaign(campaignId: string, data: Record<string, any>) {
    let response = await this.axios.patch(`/campaigns/${safeSegment(campaignId)}`, data, {
      headers: this.headers
    });
    return response.data;
  }

  async deleteCampaign(campaignId: string) {
    await this.axios.delete(`/campaigns/${safeSegment(campaignId)}`, {
      headers: this.headers
    });
  }

  async sendCampaign(campaignId: string) {
    await this.axios.post(
      `/campaigns/${safeSegment(campaignId)}/actions/send`,
      {},
      { headers: this.headers }
    );
  }

  async scheduleCampaign(campaignId: string, scheduleTime: string, timewarp?: boolean) {
    await this.axios.post(
      `/campaigns/${safeSegment(campaignId)}/actions/schedule`,
      {
        schedule_time: scheduleTime,
        timewarp: timewarp ?? false
      },
      { headers: this.headers }
    );
  }

  async unscheduleCampaign(campaignId: string) {
    await this.axios.post(
      `/campaigns/${safeSegment(campaignId)}/actions/unschedule`,
      {},
      { headers: this.headers }
    );
  }

  async cancelCampaign(campaignId: string) {
    await this.axios.post(
      `/campaigns/${safeSegment(campaignId)}/actions/cancel-send`,
      {},
      { headers: this.headers }
    );
  }

  async replicateCampaign(campaignId: string) {
    let response = await this.axios.post(
      `/campaigns/${safeSegment(campaignId)}/actions/replicate`,
      {},
      { headers: this.headers }
    );
    return response.data;
  }

  async sendTestEmail(
    campaignId: string,
    testEmails: string[],
    sendType: 'html' | 'plaintext'
  ) {
    await this.axios.post(
      `/campaigns/${safeSegment(campaignId)}/actions/test`,
      {
        test_emails: testEmails,
        send_type: sendType
      },
      { headers: this.headers }
    );
  }

  async getCampaignContent(campaignId: string) {
    let response = await this.axios.get(`/campaigns/${safeSegment(campaignId)}/content`, {
      headers: this.headers
    });
    return response.data;
  }

  async setCampaignContent(campaignId: string, data: Record<string, any>) {
    let response = await this.axios.put(
      `/campaigns/${safeSegment(campaignId)}/content`,
      data,
      {
        headers: this.headers
      }
    );
    return response.data;
  }

  async getSendChecklist(campaignId: string) {
    let response = await this.axios.get(
      `/campaigns/${safeSegment(campaignId)}/send-checklist`,
      {
        headers: this.headers
      }
    );
    return response.data;
  }

  // ─── Templates ──────────────────────────────────────────────

  async getTemplates(params?: { count?: number; offset?: number; type?: string }) {
    let response = await this.axios.get('/templates', {
      headers: this.headers,
      params: {
        count: params?.count ?? 100,
        offset: params?.offset ?? 0,
        ...(params?.type ? { type: params.type } : {})
      }
    });
    return response.data;
  }

  async getTemplate(templateId: number) {
    let response = await this.axios.get(`/templates/${safeSegment(templateId)}`, {
      headers: this.headers
    });
    return response.data;
  }

  async createTemplate(data: { name: string; html: string; folderId?: string }) {
    let body: Record<string, any> = { name: data.name, html: data.html };
    if (data.folderId) body.folder_id = data.folderId;
    let response = await this.axios.post('/templates', body, { headers: this.headers });
    return response.data;
  }

  async updateTemplate(templateId: number, data: Record<string, any>) {
    let response = await this.axios.patch(`/templates/${safeSegment(templateId)}`, data, {
      headers: this.headers
    });
    return response.data;
  }

  async deleteTemplate(templateId: number) {
    await this.axios.delete(`/templates/${safeSegment(templateId)}`, {
      headers: this.headers
    });
  }

  // ─── Automations ────────────────────────────────────────────

  async getAutomations(params?: { count?: number; offset?: number }) {
    let response = await this.axios.get('/automations', {
      headers: this.headers,
      params: { count: params?.count ?? 100, offset: params?.offset ?? 0 }
    });
    return response.data;
  }

  async getAutomation(workflowId: string) {
    let response = await this.axios.get(`/automations/${safeSegment(workflowId)}`, {
      headers: this.headers
    });
    return response.data;
  }

  async startAutomation(workflowId: string) {
    await this.axios.post(
      `/automations/${safeSegment(workflowId)}/actions/start-all-emails`,
      {},
      { headers: this.headers }
    );
  }

  async pauseAutomation(workflowId: string) {
    await this.axios.post(
      `/automations/${safeSegment(workflowId)}/actions/pause-all-emails`,
      {},
      { headers: this.headers }
    );
  }

  async archiveAutomation(workflowId: string) {
    await this.axios.post(
      `/automations/${safeSegment(workflowId)}/actions/archive`,
      {},
      { headers: this.headers }
    );
  }

  async getAutomationEmails(workflowId: string) {
    let response = await this.axios.get(`/automations/${safeSegment(workflowId)}/emails`, {
      headers: this.headers
    });
    return response.data;
  }

  async addSubscriberToAutomationQueue(
    workflowId: string,
    emailId: string,
    emailAddress: string
  ) {
    let response = await this.axios.post(
      `/automations/${safeSegment(workflowId)}/emails/${safeSegment(emailId)}/queue`,
      {
        email_address: emailAddress
      },
      { headers: this.headers }
    );
    return response.data;
  }

  async removeSubscriberFromAutomation(workflowId: string, emailAddress: string) {
    let response = await this.axios.post(
      `/automations/${safeSegment(workflowId)}/removed-subscribers`,
      {
        email_address: emailAddress
      },
      { headers: this.headers }
    );
    return response.data;
  }

  // ─── Reports ────────────────────────────────────────────────

  async getReports(params?: {
    count?: number;
    offset?: number;
    type?: string;
    sinceSendTime?: string;
  }) {
    let response = await this.axios.get('/reports', {
      headers: this.headers,
      params: {
        count: params?.count ?? 100,
        offset: params?.offset ?? 0,
        ...(params?.type ? { type: params.type } : {}),
        ...(params?.sinceSendTime ? { since_send_time: params.sinceSendTime } : {})
      }
    });
    return response.data;
  }

  async getCampaignReport(campaignId: string) {
    let response = await this.axios.get(`/reports/${safeSegment(campaignId)}`, {
      headers: this.headers
    });
    return response.data;
  }

  async getCampaignClickDetails(
    campaignId: string,
    params?: { count?: number; offset?: number }
  ) {
    let response = await this.axios.get(`/reports/${safeSegment(campaignId)}/click-details`, {
      headers: this.headers,
      params: { count: params?.count ?? 100, offset: params?.offset ?? 0 }
    });
    return response.data;
  }

  async getCampaignOpenDetails(
    campaignId: string,
    params?: { count?: number; offset?: number }
  ) {
    let response = await this.axios.get(`/reports/${safeSegment(campaignId)}/open-details`, {
      headers: this.headers,
      params: { count: params?.count ?? 100, offset: params?.offset ?? 0 }
    });
    return response.data;
  }

  async getCampaignEmailActivity(
    campaignId: string,
    params?: { count?: number; offset?: number }
  ) {
    let response = await this.axios.get(`/reports/${safeSegment(campaignId)}/email-activity`, {
      headers: this.headers,
      params: { count: params?.count ?? 100, offset: params?.offset ?? 0 }
    });
    return response.data;
  }

  async getListActivity(listId: string) {
    let response = await this.axios.get(`/lists/${safeSegment(listId)}/activity`, {
      headers: this.headers
    });
    return response.data;
  }

  async getListGrowthHistory(listId: string, params?: { count?: number; offset?: number }) {
    let response = await this.axios.get(`/lists/${safeSegment(listId)}/growth-history`, {
      headers: this.headers,
      params: { count: params?.count ?? 100, offset: params?.offset ?? 0 }
    });
    return response.data;
  }

  // ─── Search ─────────────────────────────────────────────────

  async searchMembers(query: string, listId?: string) {
    let response = await this.axios.get('/search-members', {
      headers: this.headers,
      params: {
        query,
        ...(listId ? { list_id: listId } : {})
      }
    });
    return response.data;
  }

  async searchCampaigns(query: string) {
    let response = await this.axios.get('/search-campaigns', {
      headers: this.headers,
      params: { query }
    });
    return response.data;
  }

  // ─── Webhooks ───────────────────────────────────────────────

  async getWebhooks(listId: string) {
    let response = await this.axios.get(`/lists/${safeSegment(listId)}/webhooks`, {
      headers: this.headers
    });
    return response.data;
  }

  async createWebhook(listId: string, data: Record<string, any>) {
    let response = await this.axios.post(`/lists/${safeSegment(listId)}/webhooks`, data, {
      headers: this.headers
    });
    return response.data;
  }

  async deleteWebhook(listId: string, webhookId: string) {
    await this.axios.delete(
      `/lists/${safeSegment(listId)}/webhooks/${safeSegment(webhookId)}`,
      {
        headers: this.headers
      }
    );
  }

  // ─── Events ─────────────────────────────────────────────────

  async addMemberEvent(
    listId: string,
    subscriberHash: string,
    data: { name: string; properties?: Record<string, string> }
  ) {
    await this.axios.post(
      `/lists/${safeSegment(listId)}/members/${safeSegment(subscriberHash)}/events`,
      data,
      {
        headers: this.headers
      }
    );
  }

  // ─── Merge Fields ───────────────────────────────────────────

  async getMergeFields(listId: string, params?: { count?: number; offset?: number }) {
    let response = await this.axios.get(`/lists/${safeSegment(listId)}/merge-fields`, {
      headers: this.headers,
      params: { count: params?.count ?? 100, offset: params?.offset ?? 0 }
    });
    return response.data;
  }

  async getMergeField(listId: string, mergeId: number) {
    let response = await this.axios.get(
      `/lists/${safeSegment(listId)}/merge-fields/${safeSegment(mergeId)}`,
      {
        headers: this.headers
      }
    );
    return response.data;
  }

  async createMergeField(listId: string, data: Record<string, any>) {
    let response = await this.axios.post(`/lists/${safeSegment(listId)}/merge-fields`, data, {
      headers: this.headers
    });
    return response.data;
  }

  async updateMergeField(listId: string, mergeId: number, data: Record<string, any>) {
    let response = await this.axios.patch(
      `/lists/${safeSegment(listId)}/merge-fields/${safeSegment(mergeId)}`,
      data,
      {
        headers: this.headers
      }
    );
    return response.data;
  }

  async deleteMergeField(listId: string, mergeId: number) {
    await this.axios.delete(
      `/lists/${safeSegment(listId)}/merge-fields/${safeSegment(mergeId)}`,
      {
        headers: this.headers
      }
    );
  }

  // ─── Interest Categories ────────────────────────────────────

  async getInterestCategories(listId: string, params?: { count?: number; offset?: number }) {
    let response = await this.axios.get(`/lists/${safeSegment(listId)}/interest-categories`, {
      headers: this.headers,
      params: { count: params?.count ?? 100, offset: params?.offset ?? 0 }
    });
    return response.data;
  }

  async getInterestCategory(listId: string, categoryId: string) {
    let response = await this.axios.get(
      `/lists/${safeSegment(listId)}/interest-categories/${safeSegment(categoryId)}`,
      {
        headers: this.headers
      }
    );
    return response.data;
  }

  async createInterestCategory(listId: string, data: Record<string, any>) {
    let response = await this.axios.post(
      `/lists/${safeSegment(listId)}/interest-categories`,
      data,
      {
        headers: this.headers
      }
    );
    return response.data;
  }

  async updateInterestCategory(listId: string, categoryId: string, data: Record<string, any>) {
    let response = await this.axios.patch(
      `/lists/${safeSegment(listId)}/interest-categories/${safeSegment(categoryId)}`,
      data,
      { headers: this.headers }
    );
    return response.data;
  }

  async deleteInterestCategory(listId: string, categoryId: string) {
    await this.axios.delete(
      `/lists/${safeSegment(listId)}/interest-categories/${safeSegment(categoryId)}`,
      {
        headers: this.headers
      }
    );
  }

  async getInterests(
    listId: string,
    categoryId: string,
    params?: { count?: number; offset?: number }
  ) {
    let response = await this.axios.get(
      `/lists/${safeSegment(listId)}/interest-categories/${safeSegment(categoryId)}/interests`,
      {
        headers: this.headers,
        params: { count: params?.count ?? 100, offset: params?.offset ?? 0 }
      }
    );
    return response.data;
  }

  async getInterest(listId: string, categoryId: string, interestId: string) {
    let response = await this.axios.get(
      `/lists/${safeSegment(listId)}/interest-categories/${safeSegment(categoryId)}/interests/${safeSegment(interestId)}`,
      { headers: this.headers }
    );
    return response.data;
  }

  async createInterest(listId: string, categoryId: string, data: Record<string, any>) {
    let response = await this.axios.post(
      `/lists/${safeSegment(listId)}/interest-categories/${safeSegment(categoryId)}/interests`,
      data,
      { headers: this.headers }
    );
    return response.data;
  }

  async updateInterest(
    listId: string,
    categoryId: string,
    interestId: string,
    data: Record<string, any>
  ) {
    let response = await this.axios.patch(
      `/lists/${safeSegment(listId)}/interest-categories/${safeSegment(categoryId)}/interests/${safeSegment(interestId)}`,
      data,
      { headers: this.headers }
    );
    return response.data;
  }

  async deleteInterest(listId: string, categoryId: string, interestId: string) {
    await this.axios.delete(
      `/lists/${safeSegment(listId)}/interest-categories/${safeSegment(categoryId)}/interests/${safeSegment(interestId)}`,
      { headers: this.headers }
    );
  }

  // ─── File Manager ───────────────────────────────────────────

  async getFileManagerFiles(params?: { count?: number; offset?: number }) {
    let response = await this.axios.get('/file-manager/files', {
      headers: this.headers,
      params: { count: params?.count ?? 100, offset: params?.offset ?? 0 }
    });
    return response.data;
  }

  async getFileManagerFile(fileId: number) {
    let response = await this.axios.get(`/file-manager/files/${safeSegment(fileId)}`, {
      headers: this.headers
    });
    return response.data;
  }

  async createFileManagerFile(data: { name: string; fileData: string; folderId?: number }) {
    let body: Record<string, any> = {
      name: data.name,
      file_data: data.fileData
    };

    if (data.folderId !== undefined) body.folder_id = data.folderId;

    let response = await this.axios.post('/file-manager/files', body, {
      headers: this.headers
    });
    return response.data;
  }

  async updateFileManagerFile(fileId: number, data: { name?: string; folderId?: number }) {
    let body: Record<string, any> = {};
    if (data.name) body.name = data.name;
    if (data.folderId !== undefined) body.folder_id = data.folderId;

    let response = await this.axios.patch(`/file-manager/files/${safeSegment(fileId)}`, body, {
      headers: this.headers
    });
    return response.data;
  }

  async deleteFileManagerFile(fileId: number) {
    await this.axios.delete(`/file-manager/files/${safeSegment(fileId)}`, {
      headers: this.headers
    });
  }

  async getFileManagerFolders(params?: { count?: number; offset?: number }) {
    let response = await this.axios.get('/file-manager/folders', {
      headers: this.headers,
      params: { count: params?.count ?? 100, offset: params?.offset ?? 0 }
    });
    return response.data;
  }

  async getFileManagerFolder(folderId: number) {
    let response = await this.axios.get(`/file-manager/folders/${safeSegment(folderId)}`, {
      headers: this.headers
    });
    return response.data;
  }

  async createFileManagerFolder(data: { name: string }) {
    let response = await this.axios.post('/file-manager/folders', data, {
      headers: this.headers
    });
    return response.data;
  }

  async updateFileManagerFolder(folderId: number, data: { name: string }) {
    let response = await this.axios.patch(
      `/file-manager/folders/${safeSegment(folderId)}`,
      data,
      {
        headers: this.headers
      }
    );
    return response.data;
  }

  async deleteFileManagerFolder(folderId: number) {
    await this.axios.delete(`/file-manager/folders/${safeSegment(folderId)}`, {
      headers: this.headers
    });
  }

  async getFilesInFolder(folderId: number, params?: { count?: number; offset?: number }) {
    let response = await this.axios.get(
      `/file-manager/folders/${safeSegment(folderId)}/files`,
      {
        headers: this.headers,
        params: { count: params?.count ?? 100, offset: params?.offset ?? 0 }
      }
    );
    return response.data;
  }
}
