import { buildApiServiceError, createApiServiceError, createAuthenticatedAxios } from 'slates';
import type {
  AhaComment,
  AhaEpic,
  AhaFeature,
  AhaGoal,
  AhaIdea,
  AhaInitiative,
  AhaPagination,
  AhaProduct,
  AhaRelease,
  AhaTodo,
  AhaUser
} from './types';

// Aha! uses nullable optional fields and rich-text objects in its record responses.
let normalizeAhaResponse = (value: unknown): unknown => {
  if (value === null) return undefined;
  if (Array.isArray(value)) return value.map(normalizeAhaResponse);
  if (typeof value !== 'object' || value === null) return value;
  let record: Record<string, unknown> = Object.fromEntries(
    Object.entries(value).map(([key, entry]) => {
      if (
        (key === 'description' || key === 'theme') &&
        typeof entry === 'object' &&
        entry !== null &&
        'body' in entry
      ) {
        return [key, normalizeAhaResponse(entry.body)];
      }
      if (key === 'pagination' && Array.isArray(entry)) {
        return [key, normalizeAhaResponse(entry[0])];
      }
      return [key, normalizeAhaResponse(entry)];
    })
  );
  if (record.theme !== undefined && record.description === undefined)
    record.description = record.theme;
  return record;
};

let safeSegment = (value: string | number) => {
  let segment = String(value);
  if (!segment || segment === '.' || segment === '..' || /[/\\]/.test(segment)) {
    throw createApiServiceError('Invalid identifier supplied for Aha! request path.', {
      reason: 'aha_invalid_path_segment'
    });
  }
  return encodeURIComponent(segment);
};

export class AhaClient {
  private axios: ReturnType<typeof createAuthenticatedAxios>;

  static resolveSubdomain(subdomain?: string, config?: Record<string, unknown>): string {
    let value =
      subdomain ?? (typeof config?.subdomain === 'string' ? config.subdomain : undefined);
    if (!value || !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i.test(value)) {
      throw createApiServiceError(
        'Reconnect Aha! with your account subdomain, such as company for company.aha.io.'
      );
    }
    return value;
  }

  static fromContext(ctx: {
    auth: { token: string; subdomain?: string };
    config?: Record<string, unknown>;
  }): AhaClient {
    return new AhaClient(
      AhaClient.resolveSubdomain(ctx.auth.subdomain, ctx.config),
      ctx.auth.token
    );
  }

  constructor(subdomain: string, token: string) {
    subdomain = AhaClient.resolveSubdomain(subdomain);
    this.axios = createAuthenticatedAxios({
      baseURL: `https://${subdomain}.aha.io/api/v1`,
      allowAbsoluteUrls: false,
      authHeader: { value: `Bearer ${token}` },
      headers: { Accept: 'application/json' },
      errorAdapter: error =>
        buildApiServiceError(error, { providerLabel: 'Aha!', reason: 'aha_api_error' })
    });
    this.axios.interceptors.response.use(response => {
      if (response.config.url !== '/audits')
        response.data = normalizeAhaResponse(response.data);
      return response;
    });
  }

  async listAudits(params: {
    created_since: string;
    created_before: string;
    per_page: number;
    page: number;
    after_id: string;
  }): Promise<unknown> {
    const response = await this.axios.get('/audits', { params });
    return response.data;
  }

  // ─── Products ──────────────────────────────────────────────────

  async listProducts(params?: {
    page?: number;
    perPage?: number;
  }): Promise<{ products: AhaProduct[]; pagination: AhaPagination }> {
    let query: Record<string, any> = {};
    if (params?.page) query.page = params.page;
    if (params?.perPage) query.per_page = params.perPage;

    let response = await this.axios.get('/products', { params: query });
    let data = response.data as { products: AhaProduct[]; pagination: AhaPagination };
    return data;
  }

  async getProduct(productId: string): Promise<AhaProduct> {
    let response = await this.axios.get(`/products/${safeSegment(productId)}`);
    let data = response.data as { product: AhaProduct };
    return data.product;
  }

  async createProduct(product: {
    name: string;
    prefix: string;
    description?: string;
    parentId?: string;
  }): Promise<AhaProduct> {
    let body: Record<string, any> = {
      product: {
        name: product.name,
        reference_prefix: product.prefix
      }
    };
    if (product.description) body.product.description = product.description;
    if (product.parentId) body.product.parent_id = product.parentId;

    let response = await this.axios.post('/products', body);
    let data = response.data as { product: AhaProduct };
    return data.product;
  }

  async updateProduct(
    productId: string,
    updates: { name?: string; description?: string }
  ): Promise<AhaProduct> {
    let body: Record<string, any> = { product: {} };
    if (updates.name !== undefined) body.product.name = updates.name;
    if (updates.description !== undefined) body.product.description = updates.description;

    let response = await this.axios.put(`/products/${safeSegment(productId)}`, body);
    let data = response.data as { product: AhaProduct };
    return data.product;
  }

  // ─── Releases ──────────────────────────────────────────────────

  async listReleases(
    productId: string,
    params?: { page?: number; perPage?: number }
  ): Promise<{ releases: AhaRelease[]; pagination: AhaPagination }> {
    let query: Record<string, any> = {};
    if (params?.page) query.page = params.page;
    if (params?.perPage) query.per_page = params.perPage;

    let response = await this.axios.get(`/products/${safeSegment(productId)}/releases`, {
      params: query
    });
    let data = response.data as { releases: AhaRelease[]; pagination: AhaPagination };
    return data;
  }

  async getRelease(releaseId: string): Promise<AhaRelease> {
    let response = await this.axios.get(`/releases/${safeSegment(releaseId)}`);
    let data = response.data as { release: AhaRelease };
    return data.release;
  }

  async createRelease(
    productId: string,
    release: {
      name: string;
      startDate?: string;
      releaseDate?: string;
      description?: string;
      parkingLot?: boolean;
    }
  ): Promise<AhaRelease> {
    let body: Record<string, any> = {
      release: {
        name: release.name
      }
    };
    if (release.startDate) body.release.start_date = release.startDate;
    if (release.releaseDate) body.release.release_date = release.releaseDate;
    if (release.description) body.release.theme = release.description;
    if (release.parkingLot !== undefined) body.release.parking_lot = release.parkingLot;

    let response = await this.axios.post(`/products/${safeSegment(productId)}/releases`, body);
    let data = response.data as { release: AhaRelease };
    return data.release;
  }

  async updateRelease(
    releaseId: string,
    updates: {
      name?: string;
      startDate?: string;
      releaseDate?: string;
      description?: string;
      parkingLot?: boolean;
    }
  ): Promise<AhaRelease> {
    let body: Record<string, any> = { release: {} };
    if (updates.name !== undefined) body.release.name = updates.name;
    if (updates.startDate !== undefined) body.release.start_date = updates.startDate;
    if (updates.releaseDate !== undefined) body.release.release_date = updates.releaseDate;
    if (updates.description !== undefined) body.release.theme = updates.description;
    if (updates.parkingLot !== undefined) body.release.parking_lot = updates.parkingLot;

    let response = await this.axios.put(`/releases/${safeSegment(releaseId)}`, body);
    let data = response.data as { release: AhaRelease };
    return data.release;
  }

  async deleteRelease(releaseId: string): Promise<void> {
    await this.axios.delete(`/releases/${safeSegment(releaseId)}`);
  }

  // ─── Features ──────────────────────────────────────────────────

  async listFeatures(params?: {
    productId?: string;
    releaseId?: string;
    epicId?: string;
    page?: number;
    perPage?: number;
    updatedSince?: string;
    tag?: string;
    assignedToUser?: string;
  }): Promise<{ features: AhaFeature[]; pagination: AhaPagination }> {
    let query: Record<string, any> = {};
    if (params?.page) query.page = params.page;
    if (params?.perPage) query.per_page = params.perPage;
    if (params?.updatedSince) query.updated_since = params.updatedSince;
    if (params?.tag) query.tag = params.tag;
    if (params?.assignedToUser) query.assigned_to_user = params.assignedToUser;

    let path = '/features';
    if (params?.productId) path = `/products/${safeSegment(params.productId)}/features`;
    else if (params?.releaseId) path = `/releases/${safeSegment(params.releaseId)}/features`;
    else if (params?.epicId) path = `/epics/${safeSegment(params.epicId)}/features`;

    let response = await this.axios.get(path, { params: query });
    let data = response.data as { features: AhaFeature[]; pagination: AhaPagination };
    return data;
  }

  async getFeature(featureId: string): Promise<AhaFeature> {
    let response = await this.axios.get(`/features/${safeSegment(featureId)}`);
    let data = response.data as { feature: AhaFeature };
    return data.feature;
  }

  async createFeature(
    releaseId: string,
    feature: {
      name: string;
      description?: string;
      assignedToUser?: string;
      tags?: string[];
      startDate?: string;
      dueDate?: string;
      workflowStatus?: string;
    }
  ): Promise<AhaFeature> {
    let body: Record<string, any> = {
      feature: {
        name: feature.name
      }
    };
    if (feature.description) body.feature.description = feature.description;
    if (feature.assignedToUser) body.feature.assigned_to_user = feature.assignedToUser;
    if (feature.tags) body.feature.tags = feature.tags.join(',');
    if (feature.startDate) body.feature.start_date = feature.startDate;
    if (feature.dueDate) body.feature.due_date = feature.dueDate;
    if (feature.workflowStatus) body.feature.workflow_status = feature.workflowStatus;

    let response = await this.axios.post(`/releases/${safeSegment(releaseId)}/features`, body);
    let data = response.data as { feature: AhaFeature };
    return data.feature;
  }

  async updateFeature(
    featureId: string,
    updates: {
      name?: string;
      description?: string;
      assignedToUser?: string;
      tags?: string[];
      startDate?: string;
      dueDate?: string;
      workflowStatus?: string;
    }
  ): Promise<AhaFeature> {
    let body: Record<string, any> = { feature: {} };
    if (updates.name !== undefined) body.feature.name = updates.name;
    if (updates.description !== undefined) body.feature.description = updates.description;
    if (updates.assignedToUser !== undefined)
      body.feature.assigned_to_user = updates.assignedToUser;
    if (updates.tags !== undefined) body.feature.tags = updates.tags.join(',');
    if (updates.startDate !== undefined) body.feature.start_date = updates.startDate;
    if (updates.dueDate !== undefined) body.feature.due_date = updates.dueDate;
    if (updates.workflowStatus !== undefined)
      body.feature.workflow_status = updates.workflowStatus;

    let response = await this.axios.put(`/features/${safeSegment(featureId)}`, body);
    let data = response.data as { feature: AhaFeature };
    return data.feature;
  }

  async deleteFeature(featureId: string): Promise<void> {
    await this.axios.delete(`/features/${safeSegment(featureId)}`);
  }

  // ─── Epics ─────────────────────────────────────────────────────

  async listEpics(params?: {
    productId?: string;
    releaseId?: string;
    page?: number;
    perPage?: number;
    updatedSince?: string;
  }): Promise<{ epics: AhaEpic[]; pagination: AhaPagination }> {
    let query: Record<string, any> = {};
    if (params?.page) query.page = params.page;
    if (params?.perPage) query.per_page = params.perPage;
    if (params?.updatedSince) query.updated_since = params.updatedSince;

    let path = '/epics';
    if (params?.productId) path = `/products/${safeSegment(params.productId)}/epics`;
    else if (params?.releaseId) path = `/releases/${safeSegment(params.releaseId)}/epics`;

    let response = await this.axios.get(path, { params: query });
    let data = response.data as { epics: AhaEpic[]; pagination: AhaPagination };
    return data;
  }

  async getEpic(epicId: string): Promise<AhaEpic> {
    let response = await this.axios.get(`/epics/${safeSegment(epicId)}`);
    let data = response.data as { epic: AhaEpic };
    return data.epic;
  }

  async createEpic(
    productId: string,
    epic: {
      name: string;
      description?: string;
      assignedToUser?: string;
      tags?: string[];
      workflowStatus?: string;
    }
  ): Promise<AhaEpic> {
    let body: Record<string, any> = {
      epic: {
        name: epic.name
      }
    };
    if (epic.description) body.epic.description = epic.description;
    if (epic.assignedToUser) body.epic.assigned_to_user = epic.assignedToUser;
    if (epic.tags) body.epic.tags = epic.tags.join(',');
    if (epic.workflowStatus) body.epic.workflow_status = epic.workflowStatus;

    let response = await this.axios.post(`/products/${safeSegment(productId)}/epics`, body);
    let data = response.data as { epic: AhaEpic };
    return data.epic;
  }

  async updateEpic(
    epicId: string,
    updates: {
      name?: string;
      description?: string;
      assignedToUser?: string;
      tags?: string[];
      workflowStatus?: string;
    }
  ): Promise<AhaEpic> {
    let body: Record<string, any> = { epic: {} };
    if (updates.name !== undefined) body.epic.name = updates.name;
    if (updates.description !== undefined) body.epic.description = updates.description;
    if (updates.assignedToUser !== undefined)
      body.epic.assigned_to_user = updates.assignedToUser;
    if (updates.tags !== undefined) body.epic.tags = updates.tags.join(',');
    if (updates.workflowStatus !== undefined)
      body.epic.workflow_status = updates.workflowStatus;

    let response = await this.axios.put(`/epics/${safeSegment(epicId)}`, body);
    let data = response.data as { epic: AhaEpic };
    return data.epic;
  }

  async deleteEpic(epicId: string): Promise<void> {
    await this.axios.delete(`/epics/${safeSegment(epicId)}`);
  }

  // ─── Ideas ─────────────────────────────────────────────────────

  async listIdeas(params?: {
    productId?: string;
    page?: number;
    perPage?: number;
    updatedSince?: string;
  }): Promise<{ ideas: AhaIdea[]; pagination: AhaPagination }> {
    let query: Record<string, any> = {};
    if (params?.page) query.page = params.page;
    if (params?.perPage) query.per_page = params.perPage;
    if (params?.updatedSince) query.updated_since = params.updatedSince;

    let path = params?.productId
      ? `/products/${safeSegment(params.productId)}/ideas`
      : '/ideas';

    let response = await this.axios.get(path, { params: query });
    let data = response.data as { ideas: AhaIdea[]; pagination: AhaPagination };
    return data;
  }

  async getIdea(ideaId: string): Promise<AhaIdea> {
    let response = await this.axios.get(`/ideas/${safeSegment(ideaId)}`);
    let data = response.data as { idea: AhaIdea };
    return data.idea;
  }

  async createIdea(
    productId: string,
    idea: {
      name: string;
      description?: string;
      tags?: string[];
      workflowStatus?: string;
      skipPortal?: boolean;
    }
  ): Promise<AhaIdea> {
    let body: Record<string, any> = {
      idea: {
        name: idea.name
      }
    };
    if (idea.description) body.idea.description = idea.description;
    if (idea.tags) body.idea.tags = idea.tags.join(',');
    if (idea.workflowStatus) body.idea.workflow_status = idea.workflowStatus;
    if (idea.skipPortal) body.idea.skip_portal = true;

    let response = await this.axios.post(`/products/${safeSegment(productId)}/ideas`, body);
    let data = response.data as { idea: AhaIdea };
    return data.idea;
  }

  async updateIdea(
    ideaId: string,
    updates: {
      name?: string;
      description?: string;
      tags?: string[];
      workflowStatus?: string;
    }
  ): Promise<AhaIdea> {
    let body: Record<string, any> = { idea: {} };
    if (updates.name !== undefined) body.idea.name = updates.name;
    if (updates.description !== undefined) body.idea.description = updates.description;
    if (updates.tags !== undefined) body.idea.tags = updates.tags.join(',');
    if (updates.workflowStatus !== undefined)
      body.idea.workflow_status = updates.workflowStatus;

    let response = await this.axios.put(`/ideas/${safeSegment(ideaId)}`, body);
    let data = response.data as { idea: AhaIdea };
    return data.idea;
  }

  async deleteIdea(ideaId: string): Promise<void> {
    await this.axios.delete(`/ideas/${safeSegment(ideaId)}`);
  }

  async searchIdeas(
    productId: string,
    term: string,
    params?: { page?: number; perPage?: number }
  ): Promise<{ ideas: AhaIdea[]; pagination: AhaPagination }> {
    let query: Record<string, any> = { q: term };
    if (params?.page) query.page = params.page;
    if (params?.perPage) query.per_page = params.perPage;

    let response = await this.axios.get(`/products/${safeSegment(productId)}/ideas`, {
      params: query
    });
    let data = response.data as { ideas: AhaIdea[]; pagination: AhaPagination };
    return data;
  }

  // ─── Goals ─────────────────────────────────────────────────────

  async listGoals(params?: {
    productId?: string;
    page?: number;
    perPage?: number;
    updatedSince?: string;
  }): Promise<{ goals: AhaGoal[]; pagination: AhaPagination }> {
    let query: Record<string, any> = {};
    if (params?.page) query.page = params.page;
    if (params?.perPage) query.per_page = params.perPage;
    if (params?.updatedSince) query.updated_since = params.updatedSince;

    let path = params?.productId
      ? `/products/${safeSegment(params.productId)}/goals`
      : '/goals';

    let response = await this.axios.get(path, { params: query });
    let data = response.data as { goals: AhaGoal[]; pagination: AhaPagination };
    return data;
  }

  async getGoal(goalId: string): Promise<AhaGoal> {
    let response = await this.axios.get(`/goals/${safeSegment(goalId)}`);
    let data = response.data as { goal: AhaGoal };
    return data.goal;
  }

  async createGoal(
    productId: string,
    goal: {
      name: string;
      description?: string;
    }
  ): Promise<AhaGoal> {
    let body: Record<string, any> = {
      goal: {
        name: goal.name
      }
    };
    if (goal.description) body.goal.description = goal.description;

    let response = await this.axios.post(`/products/${safeSegment(productId)}/goals`, body);
    let data = response.data as { goal: AhaGoal };
    return data.goal;
  }

  async updateGoal(
    goalId: string,
    updates: {
      name?: string;
      description?: string;
    }
  ): Promise<AhaGoal> {
    let body: Record<string, any> = { goal: {} };
    if (updates.name !== undefined) body.goal.name = updates.name;
    if (updates.description !== undefined) body.goal.description = updates.description;

    let response = await this.axios.put(`/goals/${safeSegment(goalId)}`, body);
    let data = response.data as { goal: AhaGoal };
    return data.goal;
  }

  async deleteGoal(goalId: string): Promise<void> {
    await this.axios.delete(`/goals/${safeSegment(goalId)}`);
  }

  // ─── Initiatives ───────────────────────────────────────────────

  async listInitiatives(params?: {
    productId?: string;
    page?: number;
    perPage?: number;
    updatedSince?: string;
  }): Promise<{ initiatives: AhaInitiative[]; pagination: AhaPagination }> {
    let query: Record<string, any> = {};
    if (params?.page) query.page = params.page;
    if (params?.perPage) query.per_page = params.perPage;
    if (params?.updatedSince) query.updated_since = params.updatedSince;

    let path = params?.productId
      ? `/products/${safeSegment(params.productId)}/initiatives`
      : '/initiatives';

    let response = await this.axios.get(path, { params: query });
    let data = response.data as { initiatives: AhaInitiative[]; pagination: AhaPagination };
    return data;
  }

  async getInitiative(initiativeId: string): Promise<AhaInitiative> {
    let response = await this.axios.get(`/initiatives/${safeSegment(initiativeId)}`);
    let data = response.data as { initiative: AhaInitiative };
    return data.initiative;
  }

  async createInitiative(
    productId: string,
    initiative: {
      name: string;
      description?: string;
    }
  ): Promise<AhaInitiative> {
    let body: Record<string, any> = {
      initiative: {
        name: initiative.name
      }
    };
    if (initiative.description) body.initiative.description = initiative.description;

    let response = await this.axios.post(
      `/products/${safeSegment(productId)}/initiatives`,
      body
    );
    let data = response.data as { initiative: AhaInitiative };
    return data.initiative;
  }

  async updateInitiative(
    initiativeId: string,
    updates: {
      name?: string;
      description?: string;
    }
  ): Promise<AhaInitiative> {
    let body: Record<string, any> = { initiative: {} };
    if (updates.name !== undefined) body.initiative.name = updates.name;
    if (updates.description !== undefined) body.initiative.description = updates.description;

    let response = await this.axios.put(`/initiatives/${safeSegment(initiativeId)}`, body);
    let data = response.data as { initiative: AhaInitiative };
    return data.initiative;
  }

  async deleteInitiative(initiativeId: string): Promise<void> {
    await this.axios.delete(`/initiatives/${safeSegment(initiativeId)}`);
  }

  // ─── Comments ──────────────────────────────────────────────────

  async listComments(
    recordType: string,
    recordId: string,
    params?: {
      page?: number;
      perPage?: number;
    }
  ): Promise<{ comments: AhaComment[]; pagination: AhaPagination }> {
    let query: Record<string, any> = {};
    if (params?.page) query.page = params.page;
    if (params?.perPage) query.per_page = params.perPage;

    let response = await this.axios.get(
      `/${safeSegment(recordType === 'to_dos' ? 'tasks' : recordType)}/${safeSegment(recordId)}/comments`,
      {
        params: query
      }
    );
    let data = response.data as { comments: AhaComment[]; pagination: AhaPagination };
    return data;
  }

  async createComment(
    recordType: string,
    recordId: string,
    body: string
  ): Promise<AhaComment> {
    let response = await this.axios.post(
      `/${safeSegment(recordType === 'to_dos' ? 'tasks' : recordType)}/${safeSegment(recordId)}/comments`,
      {
        comment: { body }
      }
    );
    let data = response.data as { comment: AhaComment };
    return data.comment;
  }

  async updateComment(commentId: string, body: string): Promise<AhaComment> {
    let response = await this.axios.put(`/comments/${safeSegment(commentId)}`, {
      comment: { body }
    });
    let data = response.data as { comment: AhaComment };
    return data.comment;
  }

  async deleteComment(commentId: string): Promise<void> {
    await this.axios.delete(`/comments/${safeSegment(commentId)}`);
  }

  // ─── Users ─────────────────────────────────────────────────────

  async listUsers(params?: {
    page?: number;
    perPage?: number;
    email?: string;
  }): Promise<{ users: AhaUser[]; pagination: AhaPagination }> {
    let query: Record<string, any> = {};
    if (params?.page) query.page = params.page;
    if (params?.perPage) query.per_page = params.perPage;
    if (params?.email) query.email = params.email;

    let response = await this.axios.get('/users', { params: query });
    let data = response.data as { users: AhaUser[]; pagination: AhaPagination };
    return data;
  }

  async getUser(userId: string): Promise<AhaUser> {
    let response = await this.axios.get(`/users/${safeSegment(userId)}`);
    let data = response.data as { user: AhaUser };
    return data.user;
  }

  // ─── To-dos ────────────────────────────────────────────────────

  async listTodos(
    recordType: string,
    recordId: string,
    params?: {
      page?: number;
      perPage?: number;
    }
  ): Promise<{ todos: AhaTodo[]; pagination: AhaPagination }> {
    let query: Record<string, any> = {};
    if (params?.page) query.page = params.page;
    if (params?.perPage) query.per_page = params.perPage;

    let response = await this.axios.get(
      `/${safeSegment(recordType)}/${safeSegment(recordId)}/tasks`,
      {
        params: query
      }
    );
    let data = response.data as { tasks: AhaTodo[]; pagination: AhaPagination };
    return { todos: data.tasks, pagination: data.pagination };
  }

  async createTodo(
    recordType: string,
    recordId: string,
    todo: {
      name: string;
      body?: string;
      dueDate?: string;
      assignees?: string[];
    }
  ): Promise<AhaTodo> {
    let taskableTypes: Record<string, string> = {
      features: 'Feature',
      releases: 'Release',
      requirements: 'Requirement',
      epics: 'Epic',
      ideas: 'Ideas::Idea'
    };
    let taskableType = taskableTypes[recordType];
    if (!taskableType)
      throw createApiServiceError('Unsupported parent record type for a to-do.');
    let assignedToUsers: { email: string }[] = [];
    for (let userId of todo.assignees ?? []) {
      let user = await this.getUser(userId);
      if (!user.email)
        throw createApiServiceError(
          `Aha! user ${userId} has no email address for to-do assignment.`
        );
      assignedToUsers.push({ email: user.email });
    }
    let body = {
      task: {
        name: todo.name,
        body: todo.body ?? todo.name,
        taskable_type: taskableType,
        taskable_id: recordId,
        due_date: todo.dueDate,
        ...(assignedToUsers.length ? { assigned_to_users: assignedToUsers } : {})
      }
    };
    let response = await this.axios.post('/tasks', body);
    let data = response.data as { task: AhaTodo };
    return data.task;
  }

  async updateTodo(
    todoId: string,
    updates: {
      name?: string;
      body?: string;
      dueDate?: string;
      completed?: boolean;
    }
  ): Promise<AhaTodo> {
    let body: Record<string, any> = { task: {} };
    if (updates.name !== undefined) body.task.name = updates.name;
    if (updates.body !== undefined) body.task.body = updates.body;
    if (updates.dueDate !== undefined) body.task.due_date = updates.dueDate;
    if (updates.completed !== undefined)
      body.task.status = updates.completed ? 'complete' : 'pending';

    let response = await this.axios.put(`/tasks/${safeSegment(todoId)}`, body);
    let data = response.data as { task: AhaTodo };
    return data.task;
  }

  async deleteTodo(todoId: string): Promise<void> {
    await this.axios.delete(`/tasks/${safeSegment(todoId)}`);
  }

  // ─── Me (Current User) ────────────────────────────────────────

  async getMe(): Promise<AhaUser> {
    let response = await this.axios.get('/me');
    let data = response.data as { user: AhaUser };
    return data.user;
  }
}
