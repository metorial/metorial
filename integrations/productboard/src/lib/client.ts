import { buildApiServiceError, createApiServiceError, createAuthenticatedAxios } from 'slates';

export interface PaginatedResponse<T> {
  data: T[];
  pageCursor?: string;
  totalResults?: number;
  links?: {
    next?: string;
  };
}

export interface PaginationParams {
  pageCursor?: string;
  pageLimit?: number;
}

let safeSegment = (value: string | number) => {
  let segment = String(value);
  if (!segment || segment === '.' || segment === '..' || /[/\\]/.test(segment)) {
    throw createApiServiceError('Invalid identifier supplied for Productboard request path.', {
      reason: 'productboard_invalid_path_segment'
    });
  }
  return encodeURIComponent(segment);
};

export class Client {
  private api: ReturnType<typeof createAuthenticatedAxios>;
  private currentApi: ReturnType<typeof createAuthenticatedAxios>;
  private oauthApi: ReturnType<typeof createAuthenticatedAxios>;
  private token: string;

  constructor(config: { token: string }) {
    this.token = config.token;
    this.api = createAuthenticatedAxios({
      baseURL: 'https://api.productboard.com',
      allowAbsoluteUrls: false,
      headers: {
        Authorization: `Bearer ${config.token}`,
        'X-Version': '1',
        'Content-Type': 'application/json'
      },
      errorAdapter: error =>
        buildApiServiceError(error, {
          providerLabel: 'Productboard',
          reason: 'productboard_api_error'
        })
    });
    this.currentApi = createAuthenticatedAxios({
      baseURL: 'https://api.productboard.com/v2',
      allowAbsoluteUrls: false,
      authHeader: { value: `Bearer ${config.token}` },
      errorAdapter: error =>
        buildApiServiceError(error, {
          providerLabel: 'Productboard',
          reason: 'productboard_api_error'
        })
    });
    this.oauthApi = createAuthenticatedAxios({
      baseURL: 'https://app.productboard.com',
      allowAbsoluteUrls: false,
      contentType: false,
      errorAdapter: error =>
        buildApiServiceError(error, {
          providerLabel: 'Productboard',
          reason: 'productboard_oauth_error'
        })
    });
  }

  async listEntityConfigurations(params: { types?: string[]; pageCursor?: string }) {
    let query = new URLSearchParams();
    for (let type of params.types ?? []) query.append('type[]', type);
    if (params.pageCursor) query.set('pageCursor', params.pageCursor);
    return this.listCurrentEntities('/entities/configurations', query);
  }

  async listEntities(params: {
    types?: string[];
    pageCursor?: string;
    name?: string;
    archived?: boolean;
    parentId?: string;
    fields?: string[];
  }) {
    let query = new URLSearchParams();
    for (let type of params.types ?? []) query.append('type[]', type);
    for (let field of params.fields ?? []) query.append('fields[]', field);
    if (params.pageCursor) query.set('pageCursor', params.pageCursor);
    if (params.name !== undefined) query.set('name', params.name);
    if (params.archived !== undefined) query.set('archived', String(params.archived));
    if (params.parentId !== undefined) query.set('parent[id]', params.parentId);
    return this.listCurrentEntities('/entities', query);
  }

  async searchFeaturesByTimestamp(
    field: 'createdAt' | 'updatedAt',
    from: string,
    to: string,
    pageCursor?: string
  ): Promise<unknown> {
    let response = await this.currentApi.post(
      '/entities/search',
      {
        data: {
          filter: { type: ['feature'], [field]: { from, to } },
          return: { fields: ['name'] }
        }
      },
      { params: { pageCursor }, maxContentLength: 4 * 1024 * 1024 }
    );
    return response.data;
  }

  private async listCurrentEntities(path: string, params: URLSearchParams) {
    let response = await this.currentApi.get<{
      data: Record<string, unknown>[];
      links?: { next?: string | null };
    }>(path, { params });
    if (!Array.isArray(response.data?.data)) {
      throw createApiServiceError('Productboard returned an invalid entity list response.', {
        reason: 'invalid_productboard_response'
      });
    }
    let pageCursor: string | undefined;
    if (response.data.links?.next) {
      try {
        pageCursor =
          new URL(response.data.links.next, 'https://api.productboard.com').searchParams.get(
            'pageCursor'
          ) ?? undefined;
      } catch {
        throw createApiServiceError('Productboard returned an invalid pagination link.', {
          reason: 'invalid_productboard_response'
        });
      }
    }
    return { data: response.data.data, pageCursor };
  }

  async getCurrentUser() {
    let response = await this.oauthApi.get<{
      application: { uid: string };
      resource_owner: { name?: string; email?: string };
      space: { name: string; domain: string };
      scopes: string[];
      expires_in: number;
    }>('/oauth2/token/info', { params: { access_token: this.token } });
    if (
      typeof response.data?.application?.uid !== 'string' ||
      !response.data.resource_owner ||
      typeof response.data.space?.name !== 'string' ||
      typeof response.data.space?.domain !== 'string' ||
      !Array.isArray(response.data.scopes) ||
      typeof response.data.expires_in !== 'number'
    ) {
      throw createApiServiceError('Productboard returned an invalid OAuth profile response.', {
        reason: 'invalid_productboard_response'
      });
    }
    return {
      applicationId: response.data.application.uid,
      user: response.data.resource_owner,
      workspace: response.data.space,
      scopes: response.data.scopes,
      expiresIn: response.data.expires_in
    };
  }

  // ---- Features ----

  async listFeatures(
    params?: PaginationParams & {
      updatedSince?: string;
    }
  ): Promise<PaginatedResponse<any>> {
    let queryParams: Record<string, string> = {};
    if (params?.pageCursor) queryParams.pageCursor = params.pageCursor;
    if (params?.pageLimit) queryParams.pageLimit = String(params.pageLimit);
    if (params?.updatedSince) queryParams.updatedSince = params.updatedSince;

    let response = await this.api.get('/features', { params: queryParams });
    return response.data;
  }

  async getFeature(featureId: string): Promise<any> {
    let response = await this.api.get(`/features/${safeSegment(featureId)}`);
    return response.data.data;
  }

  async createFeature(data: {
    name: string;
    description?: string;
    status?: { id: string };
    parent?: {
      feature?: { id: string };
      component?: { id: string };
      product?: { id: string };
    };
    timeframe?: { startDate?: string; endDate?: string };
    assignee?: { email: string };
  }): Promise<any> {
    let response = await this.api.post('/features', { data });
    return response.data.data;
  }

  async updateFeature(
    featureId: string,
    data: {
      name?: string;
      description?: string;
      status?: { id: string };
      parent?: {
        feature?: { id: string };
        component?: { id: string };
        product?: { id: string };
      };
      timeframe?: { startDate?: string; endDate?: string };
      assignee?: { email: string };
    }
  ): Promise<any> {
    let response = await this.api.put(`/features/${safeSegment(featureId)}`, { data });
    return response.data.data;
  }

  async deleteFeature(featureId: string): Promise<void> {
    await this.api.delete(`/features/${safeSegment(featureId)}`);
  }

  async listFeatureStatuses(): Promise<any[]> {
    let response = await this.api.get('/feature-statuses');
    return response.data.data;
  }

  // ---- Notes ----

  async listNotes(
    params?: PaginationParams & {
      updatedSince?: string;
    }
  ): Promise<PaginatedResponse<any>> {
    let queryParams: Record<string, string> = {};
    if (params?.pageCursor) queryParams.pageCursor = params.pageCursor;
    if (params?.pageLimit) queryParams.pageLimit = String(params.pageLimit);
    if (params?.updatedSince) queryParams.updatedSince = params.updatedSince;

    let response = await this.api.get('/notes', { params: queryParams });
    return response.data;
  }

  async getNote(noteId: string): Promise<any> {
    let response = await this.api.get(`/notes/${safeSegment(noteId)}`);
    return response.data.data;
  }

  async createNote(data: {
    title: string;
    content?: string;
    displayUrl?: string;
    source?: { origin: string; record_id?: string };
    tags?: string[];
    customerEmail?: string;
    companyName?: string;
    user?: { email: string };
  }): Promise<any> {
    let response = await this.api.post('/notes', data);
    return response.data.data;
  }

  async updateNote(
    noteId: string,
    data: {
      title?: string;
      content?: string;
      tags?: string[];
    }
  ): Promise<any> {
    let response = await this.api.put(`/notes/${safeSegment(noteId)}`, data);
    return response.data.data;
  }

  async deleteNote(noteId: string): Promise<void> {
    await this.api.delete(`/notes/${safeSegment(noteId)}`);
  }

  // ---- Products ----

  async listProducts(params?: PaginationParams): Promise<PaginatedResponse<any>> {
    let queryParams: Record<string, string> = {};
    if (params?.pageCursor) queryParams.pageCursor = params.pageCursor;
    if (params?.pageLimit) queryParams.pageLimit = String(params.pageLimit);

    let response = await this.api.get('/products', { params: queryParams });
    return response.data;
  }

  // ---- Components ----

  async listComponents(params?: PaginationParams): Promise<PaginatedResponse<any>> {
    let queryParams: Record<string, string> = {};
    if (params?.pageCursor) queryParams.pageCursor = params.pageCursor;
    if (params?.pageLimit) queryParams.pageLimit = String(params.pageLimit);

    let response = await this.api.get('/components', { params: queryParams });
    return response.data;
  }

  // ---- Companies ----

  async listCompanies(params?: PaginationParams): Promise<PaginatedResponse<any>> {
    let queryParams: Record<string, string> = {};
    if (params?.pageCursor) queryParams.pageCursor = params.pageCursor;
    if (params?.pageLimit) queryParams.pageLimit = String(params.pageLimit);

    let response = await this.api.get('/companies', { params: queryParams });
    return response.data;
  }

  async createCompany(data: {
    name: string;
    domain?: string;
    customFields?: Record<string, any>;
  }): Promise<any> {
    let response = await this.api.post('/companies', { data });
    return response.data.data;
  }

  async updateCompany(
    companyId: string,
    data: {
      name?: string;
      domain?: string;
      customFields?: Record<string, any>;
    }
  ): Promise<any> {
    let response = await this.api.put(`/companies/${safeSegment(companyId)}`, { data });
    return response.data.data;
  }

  // ---- Users (feedback users, not workspace members) ----

  async listUsers(params?: PaginationParams): Promise<PaginatedResponse<any>> {
    let queryParams: Record<string, string> = {};
    if (params?.pageCursor) queryParams.pageCursor = params.pageCursor;
    if (params?.pageLimit) queryParams.pageLimit = String(params.pageLimit);

    let response = await this.api.get('/users', { params: queryParams });
    return response.data;
  }

  async createUser(data: {
    email: string;
    name?: string;
    externalId?: string;
    company?: { id: string };
  }): Promise<any> {
    let response = await this.api.post('/users', { data });
    return response.data.data;
  }

  async updateUser(
    userId: string,
    data: {
      name?: string;
      externalId?: string;
      company?: { id: string };
    }
  ): Promise<any> {
    let response = await this.api.put(`/users/${safeSegment(userId)}`, { data });
    return response.data.data;
  }

  async deleteUser(userId: string): Promise<void> {
    await this.api.delete(`/users/${safeSegment(userId)}`);
  }

  // ---- Custom Fields ----

  async listCustomFields(params?: PaginationParams): Promise<PaginatedResponse<any>> {
    let queryParams: Record<string, string> = {};
    if (params?.pageCursor) queryParams.pageCursor = params.pageCursor;
    if (params?.pageLimit) queryParams.pageLimit = String(params.pageLimit);

    let response = await this.api.get('/custom-fields', { params: queryParams });
    return response.data;
  }

  async getCustomFieldValues(entityType: string, entityId: string): Promise<any[]> {
    let response = await this.api.get(
      `/${safeSegment(entityType)}/${safeSegment(entityId)}/custom-fields`
    );
    return response.data.data;
  }

  async setCustomFieldValue(
    entityType: string,
    entityId: string,
    customFieldId: string,
    value: any
  ): Promise<any> {
    let response = await this.api.put(
      `/${safeSegment(entityType)}/${safeSegment(entityId)}/custom-fields/${safeSegment(customFieldId)}`,
      { value }
    );
    return response.data;
  }

  async deleteCustomFieldValue(
    entityType: string,
    entityId: string,
    customFieldId: string
  ): Promise<void> {
    await this.api.delete(
      `/${safeSegment(entityType)}/${safeSegment(entityId)}/custom-fields/${safeSegment(customFieldId)}`
    );
  }

  // ---- Releases ----

  async listReleases(params?: PaginationParams): Promise<PaginatedResponse<any>> {
    let queryParams: Record<string, string> = {};
    if (params?.pageCursor) queryParams.pageCursor = params.pageCursor;
    if (params?.pageLimit) queryParams.pageLimit = String(params.pageLimit);

    let response = await this.api.get('/releases', { params: queryParams });
    return response.data;
  }

  async getRelease(releaseId: string): Promise<any> {
    let response = await this.api.get(`/releases/${safeSegment(releaseId)}`);
    return response.data.data;
  }

  async createRelease(data: {
    name: string;
    description?: string;
    startDate?: string;
    endDate?: string;
    releaseGroup?: { id: string };
  }): Promise<any> {
    let response = await this.api.post('/releases', { data });
    return response.data.data;
  }

  async updateRelease(
    releaseId: string,
    data: {
      name?: string;
      description?: string;
      startDate?: string;
      endDate?: string;
    }
  ): Promise<any> {
    let response = await this.api.put(`/releases/${safeSegment(releaseId)}`, { data });
    return response.data.data;
  }

  async deleteRelease(releaseId: string): Promise<void> {
    await this.api.delete(`/releases/${safeSegment(releaseId)}`);
  }

  // ---- Release Groups ----

  async listReleaseGroups(params?: PaginationParams): Promise<PaginatedResponse<any>> {
    let queryParams: Record<string, string> = {};
    if (params?.pageCursor) queryParams.pageCursor = params.pageCursor;
    if (params?.pageLimit) queryParams.pageLimit = String(params.pageLimit);

    let response = await this.api.get('/release-groups', { params: queryParams });
    return response.data;
  }

  // ---- Feature-Release Assignments ----

  async assignFeatureToRelease(featureId: string, releaseId: string): Promise<any> {
    let response = await this.api.post('/feature-release-assignments', {
      data: {
        feature: { id: featureId },
        release: { id: releaseId }
      }
    });
    return response.data.data;
  }

  async unassignFeatureFromRelease(featureId: string, releaseId: string): Promise<void> {
    await this.api.delete(`/feature-release-assignments`, {
      data: {
        data: {
          feature: { id: featureId },
          release: { id: releaseId }
        }
      }
    });
  }

  // ---- Objectives ----

  async listObjectives(params?: PaginationParams): Promise<PaginatedResponse<any>> {
    let queryParams: Record<string, string> = {};
    if (params?.pageCursor) queryParams.pageCursor = params.pageCursor;
    if (params?.pageLimit) queryParams.pageLimit = String(params.pageLimit);

    let response = await this.api.get('/objectives', { params: queryParams });
    return response.data;
  }

  async getObjective(objectiveId: string): Promise<any> {
    let response = await this.api.get(`/objectives/${safeSegment(objectiveId)}`);
    return response.data.data;
  }

  async createObjective(data: {
    name: string;
    description?: string;
    state?: string;
    timeframe?: { startDate?: string; endDate?: string };
  }): Promise<any> {
    let response = await this.api.post('/objectives', { data });
    return response.data.data;
  }

  async updateObjective(
    objectiveId: string,
    data: {
      name?: string;
      description?: string;
      state?: string;
      timeframe?: { startDate?: string; endDate?: string };
    }
  ): Promise<any> {
    let response = await this.api.put(`/objectives/${safeSegment(objectiveId)}`, { data });
    return response.data.data;
  }

  async deleteObjective(objectiveId: string): Promise<void> {
    await this.api.delete(`/objectives/${safeSegment(objectiveId)}`);
  }

  // ---- Key Results ----

  async listKeyResults(
    params?: PaginationParams & {
      objectiveId?: string;
    }
  ): Promise<PaginatedResponse<any>> {
    let queryParams: Record<string, string> = {};
    if (params?.pageCursor) queryParams.pageCursor = params.pageCursor;
    if (params?.pageLimit) queryParams.pageLimit = String(params.pageLimit);
    if (params?.objectiveId) queryParams['objective.id'] = params.objectiveId;

    let response = await this.api.get('/key-results', { params: queryParams });
    return response.data;
  }

  async getKeyResult(keyResultId: string): Promise<any> {
    let response = await this.api.get(`/key-results/${safeSegment(keyResultId)}`);
    return response.data.data;
  }

  async createKeyResult(data: {
    name: string;
    description?: string;
    objective?: { id: string };
    targetValue?: number;
    currentValue?: number;
  }): Promise<any> {
    let response = await this.api.post('/key-results', { data });
    return response.data.data;
  }

  async updateKeyResult(
    keyResultId: string,
    data: {
      name?: string;
      description?: string;
      targetValue?: number;
      currentValue?: number;
    }
  ): Promise<any> {
    let response = await this.api.put(`/key-results/${safeSegment(keyResultId)}`, { data });
    return response.data.data;
  }

  async deleteKeyResult(keyResultId: string): Promise<void> {
    await this.api.delete(`/key-results/${safeSegment(keyResultId)}`);
  }

  // ---- Initiatives ----

  async listInitiatives(params?: PaginationParams): Promise<PaginatedResponse<any>> {
    let queryParams: Record<string, string> = {};
    if (params?.pageCursor) queryParams.pageCursor = params.pageCursor;
    if (params?.pageLimit) queryParams.pageLimit = String(params.pageLimit);

    let response = await this.api.get('/initiatives', { params: queryParams });
    return response.data;
  }

  async getInitiative(initiativeId: string): Promise<any> {
    let response = await this.api.get(`/initiatives/${safeSegment(initiativeId)}`);
    return response.data.data;
  }

  async createInitiative(data: {
    name: string;
    description?: string;
    state?: string;
    timeframe?: { startDate?: string; endDate?: string };
  }): Promise<any> {
    let response = await this.api.post('/initiatives', { data });
    return response.data.data;
  }

  async updateInitiative(
    initiativeId: string,
    data: {
      name?: string;
      description?: string;
      state?: string;
      timeframe?: { startDate?: string; endDate?: string };
    }
  ): Promise<any> {
    let response = await this.api.put(`/initiatives/${safeSegment(initiativeId)}`, { data });
    return response.data.data;
  }

  async deleteInitiative(initiativeId: string): Promise<void> {
    await this.api.delete(`/initiatives/${safeSegment(initiativeId)}`);
  }

  // ---- Webhooks ----

  async listWebhooks(params?: PaginationParams): Promise<PaginatedResponse<any>> {
    let queryParams: Record<string, string> = {};
    if (params?.pageCursor) queryParams.pageCursor = params.pageCursor;
    if (params?.pageLimit) queryParams.pageLimit = String(params.pageLimit);

    let response = await this.api.get('/webhooks', { params: queryParams });
    return response.data;
  }

  async createWebhook(data: { notificationUrl: string; eventType: string }): Promise<any> {
    let response = await this.api.post('/webhooks', { data });
    return response.data.data;
  }

  async getWebhook(webhookId: string): Promise<any> {
    let response = await this.api.get(`/webhooks/${safeSegment(webhookId)}`);
    return response.data.data;
  }

  async deleteWebhook(webhookId: string): Promise<void> {
    await this.api.delete(`/webhooks/${safeSegment(webhookId)}`);
  }
}
