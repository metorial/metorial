import { createApiServiceError, createAxios } from 'slates';

export interface NotebookResponse {
  notebookId: string;
  displayName: string;
  createdDateTime: string;
  lastModifiedDateTime: string;
  isDefault: boolean;
  isShared: boolean;
  sectionsUrl: string;
  sectionGroupsUrl: string;
  selfUrl: string;
  createdBy: { user?: { displayName?: string; userId?: string } };
  lastModifiedBy: { user?: { displayName?: string; userId?: string } };
}

export interface SectionResponse {
  sectionId: string;
  displayName: string;
  createdDateTime: string;
  lastModifiedDateTime: string;
  isDefault: boolean;
  pagesUrl: string;
  selfUrl: string;
  parentNotebookId?: string;
  parentSectionGroupId?: string;
}

export interface SectionGroupResponse {
  sectionGroupId: string;
  displayName: string;
  createdDateTime: string;
  lastModifiedDateTime: string;
  sectionsUrl: string;
  sectionGroupsUrl: string;
  selfUrl: string;
  parentNotebookId?: string;
  parentSectionGroupId?: string;
}

export interface PageResponse {
  pageId: string;
  title: string;
  createdDateTime: string;
  lastModifiedDateTime: string;
  contentUrl: string;
  selfUrl: string;
  parentSectionId?: string;
  level: number;
  order: number;
}

export interface PagePreviewResponse {
  previewText: string;
}

export interface CopyOperationResponse {
  operationId: string;
  status: string;
  resourceLocation?: string;
  percentComplete?: string;
  createdDateTime: string;
}

export interface OneNoteOperationResponse extends CopyOperationResponse {
  resourceId?: string;
  lastActionDateTime?: string;
  error?: any;
}

let mapNotebook = (nb: any): NotebookResponse => ({
  notebookId: nb.id,
  displayName: nb.displayName,
  createdDateTime: nb.createdDateTime,
  lastModifiedDateTime: nb.lastModifiedDateTime,
  isDefault: nb.isDefault ?? false,
  isShared: nb.isShared ?? false,
  sectionsUrl: nb.sectionsUrl ?? '',
  sectionGroupsUrl: nb.sectionGroupsUrl ?? '',
  selfUrl: nb.self ?? '',
  createdBy: nb.createdBy ?? {},
  lastModifiedBy: nb.lastModifiedBy ?? {}
});

let mapSection = (s: any): SectionResponse => ({
  sectionId: s.id,
  displayName: s.displayName,
  createdDateTime: s.createdDateTime,
  lastModifiedDateTime: s.lastModifiedDateTime,
  isDefault: s.isDefault ?? false,
  pagesUrl: s.pagesUrl ?? '',
  selfUrl: s.self ?? '',
  parentNotebookId: s.parentNotebook?.id,
  parentSectionGroupId: s.parentSectionGroup?.id
});

let mapSectionGroup = (sg: any): SectionGroupResponse => ({
  sectionGroupId: sg.id,
  displayName: sg.displayName,
  createdDateTime: sg.createdDateTime,
  lastModifiedDateTime: sg.lastModifiedDateTime,
  sectionsUrl: sg.sectionsUrl ?? '',
  sectionGroupsUrl: sg.sectionGroupsUrl ?? '',
  selfUrl: sg.self ?? '',
  parentNotebookId: sg.parentNotebook?.id,
  parentSectionGroupId: sg.parentSectionGroup?.id
});

let mapPage = (p: any): PageResponse => ({
  pageId: p.id,
  title: p.title ?? '',
  createdDateTime: p.createdDateTime,
  lastModifiedDateTime: p.lastModifiedDateTime,
  contentUrl: p.contentUrl ?? '',
  selfUrl: p.self ?? '',
  parentSectionId: p.parentSection?.id,
  level: p.level ?? 0,
  order: p.order ?? 0
});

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
      reason: 'onenote_invalid_path_segment'
    });
  }
  return encodeURIComponent(value);
};

export let resolvePageChangeLink = (raw: string, accountId: string) => {
  let url: URL | undefined;
  try {
    url = new URL(raw, 'https://graph.microsoft.com/v1.0/');
  } catch {
    // Report invalid URLs and URLs outside this account's page collection identically.
  }
  if (
    !url ||
    url.origin !== 'https://graph.microsoft.com' ||
    url.username ||
    url.password ||
    url.hash ||
    ![
      '/v1.0/me/onenote/pages',
      `/v1.0/users/${safeSegment(accountId).toLowerCase()}/onenote/pages`
    ].includes(url.pathname.toLowerCase())
  ) {
    throw createApiServiceError(
      'The continuation does not belong to this OneNote page collection.',
      {
        reason: 'onenote_page_change_link_invalid'
      }
    );
  }
  return url.pathname.slice('/v1.0'.length) + url.search;
};

export class Client {
  private http: ReturnType<typeof createAxios>;

  constructor(config: { token: string }) {
    this.http = createAxios({
      baseURL: 'https://graph.microsoft.com/v1.0',
      allowAbsoluteUrls: false,
      headers: {
        Authorization: `Bearer ${config.token}`
      }
    });
  }

  async getCurrentUser(): Promise<unknown> {
    let response = await this.http.get('/me', { params: { $select: 'id' } });
    return response.data;
  }

  async listPageChanges(opts: {
    accountId: string;
    from: string;
    to: string;
    nextLink?: string;
  }): Promise<unknown> {
    let filter = `lastModifiedDateTime ge ${opts.from} and lastModifiedDateTime lt ${opts.to}`;
    let response = await this.http.get(
      opts.nextLink
        ? resolvePageChangeLink(opts.nextLink, opts.accountId)
        : // OneNote requires %20 for query spaces:
          // https://learn.microsoft.com/en-us/graph/onenote-get-content
          // The default page size has a documented continuation when more pages exist.
          `/me/onenote/pages?$filter=${encodeURIComponent(filter)}`
    );
    return response.data;
  }

  // --- Notebooks ---

  async listNotebooks(params?: {
    filter?: string;
    orderBy?: string;
    top?: number;
    skip?: number;
    select?: string;
  }): Promise<{ notebooks: NotebookResponse[]; nextLink?: string }> {
    let queryParams: Record<string, string> = {};
    if (params?.filter) queryParams.$filter = params.filter;
    if (params?.orderBy) queryParams.$orderby = params.orderBy;
    if (params?.top) queryParams.$top = String(params.top);
    if (params?.skip) queryParams.$skip = String(params.skip);
    if (params?.select) queryParams.$select = params.select;

    let response = await this.http.get('/me/onenote/notebooks', { params: queryParams });
    let data = response.data;

    return {
      notebooks: (data.value ?? []).map(mapNotebook),
      nextLink: data['@odata.nextLink']
    };
  }

  async getNotebook(notebookId: string): Promise<NotebookResponse> {
    let response = await this.http.get(`/me/onenote/notebooks/${safeSegment(notebookId)}`);
    return mapNotebook(response.data);
  }

  async createNotebook(displayName: string): Promise<NotebookResponse> {
    let response = await this.http.post('/me/onenote/notebooks', { displayName });
    return mapNotebook(response.data);
  }

  async deleteNotebook(notebookId: string): Promise<void> {
    await this.http.delete(`/me/onenote/notebooks/${safeSegment(notebookId)}`);
  }

  async copyNotebook(
    notebookId: string,
    params: {
      groupId?: string;
      renameAs?: string;
      siteCollectionId?: string;
      siteId?: string;
    }
  ): Promise<CopyOperationResponse> {
    let response = await this.http.post(
      `/me/onenote/notebooks/${safeSegment(notebookId)}/copyNotebook`,
      params
    );
    let op = response.data;
    return {
      operationId: op.id ?? '',
      status: op.status ?? 'unknown',
      resourceLocation: op.resourceLocation,
      percentComplete: op.percentComplete,
      createdDateTime: op.createdDateTime ?? new Date().toISOString()
    };
  }

  // --- Sections ---

  async listSections(
    notebookId: string,
    params?: {
      filter?: string;
      orderBy?: string;
      top?: number;
      skip?: number;
      select?: string;
    }
  ): Promise<{ sections: SectionResponse[]; nextLink?: string }> {
    let queryParams: Record<string, string> = {};
    if (params?.filter) queryParams.$filter = params.filter;
    if (params?.orderBy) queryParams.$orderby = params.orderBy;
    if (params?.top) queryParams.$top = String(params.top);
    if (params?.skip) queryParams.$skip = String(params.skip);
    if (params?.select) queryParams.$select = params.select;

    let response = await this.http.get(
      `/me/onenote/notebooks/${safeSegment(notebookId)}/sections`,
      {
        params: queryParams
      }
    );
    let data = response.data;

    return {
      sections: (data.value ?? []).map(mapSection),
      nextLink: data['@odata.nextLink']
    };
  }

  async getSection(sectionId: string): Promise<SectionResponse> {
    let response = await this.http.get(`/me/onenote/sections/${safeSegment(sectionId)}`);
    return mapSection(response.data);
  }

  async createSection(notebookId: string, displayName: string): Promise<SectionResponse> {
    let response = await this.http.post(
      `/me/onenote/notebooks/${safeSegment(notebookId)}/sections`,
      {
        displayName
      }
    );
    return mapSection(response.data);
  }

  async deleteSection(sectionId: string): Promise<void> {
    await this.http.delete(`/me/onenote/sections/${safeSegment(sectionId)}`);
  }

  async createSectionInGroup(
    sectionGroupId: string,
    displayName: string
  ): Promise<SectionResponse> {
    let response = await this.http.post(
      `/me/onenote/sectionGroups/${safeSegment(sectionGroupId)}/sections`,
      { displayName }
    );
    return mapSection(response.data);
  }

  async copySection(
    sectionId: string,
    params: {
      destinationNotebookId?: string;
      destinationSectionGroupId?: string;
      renameAs?: string;
      siteCollectionId?: string;
      siteId?: string;
      groupId?: string;
    }
  ): Promise<CopyOperationResponse> {
    let body: Record<string, string> = {};
    if (params.destinationNotebookId) body.id = params.destinationNotebookId;
    if (params.destinationSectionGroupId) body.id = params.destinationSectionGroupId;
    if (params.renameAs) body.renameAs = params.renameAs;
    if (params.siteCollectionId) body.siteCollectionId = params.siteCollectionId;
    if (params.siteId) body.siteId = params.siteId;
    if (params.groupId) body.groupId = params.groupId;

    let response = await this.http.post(
      `/me/onenote/sections/${safeSegment(sectionId)}/copyToNotebook`,
      body
    );
    let op = response.data;
    return {
      operationId: op.id ?? '',
      status: op.status ?? 'unknown',
      resourceLocation: op.resourceLocation,
      percentComplete: op.percentComplete,
      createdDateTime: op.createdDateTime ?? new Date().toISOString()
    };
  }

  // --- Section Groups ---

  async listSectionGroups(
    notebookId: string,
    params?: {
      filter?: string;
      orderBy?: string;
      top?: number;
      skip?: number;
    }
  ): Promise<{ sectionGroups: SectionGroupResponse[]; nextLink?: string }> {
    let queryParams: Record<string, string> = {};
    if (params?.filter) queryParams.$filter = params.filter;
    if (params?.orderBy) queryParams.$orderby = params.orderBy;
    if (params?.top) queryParams.$top = String(params.top);
    if (params?.skip) queryParams.$skip = String(params.skip);

    let response = await this.http.get(
      `/me/onenote/notebooks/${safeSegment(notebookId)}/sectionGroups`,
      {
        params: queryParams
      }
    );
    let data = response.data;

    return {
      sectionGroups: (data.value ?? []).map(mapSectionGroup),
      nextLink: data['@odata.nextLink']
    };
  }

  async getSectionGroup(sectionGroupId: string): Promise<SectionGroupResponse> {
    let response = await this.http.get(
      `/me/onenote/sectionGroups/${safeSegment(sectionGroupId)}`
    );
    return mapSectionGroup(response.data);
  }

  async createSectionGroup(
    notebookId: string,
    displayName: string
  ): Promise<SectionGroupResponse> {
    let response = await this.http.post(
      `/me/onenote/notebooks/${safeSegment(notebookId)}/sectionGroups`,
      {
        displayName
      }
    );
    return mapSectionGroup(response.data);
  }

  async deleteSectionGroup(sectionGroupId: string): Promise<void> {
    await this.http.delete(`/me/onenote/sectionGroups/${safeSegment(sectionGroupId)}`);
  }

  async createNestedSectionGroup(
    parentSectionGroupId: string,
    displayName: string
  ): Promise<SectionGroupResponse> {
    let response = await this.http.post(
      `/me/onenote/sectionGroups/${safeSegment(parentSectionGroupId)}/sectionGroups`,
      { displayName }
    );
    return mapSectionGroup(response.data);
  }

  // --- Pages ---

  async listPages(
    sectionId: string,
    params?: {
      filter?: string;
      orderBy?: string;
      top?: number;
      skip?: number;
      select?: string;
      search?: string;
    }
  ): Promise<{ pages: PageResponse[]; nextLink?: string }> {
    let queryParams: Record<string, string> = {};
    if (params?.filter) queryParams.$filter = params.filter;
    if (params?.orderBy) queryParams.$orderby = params.orderBy;
    if (params?.top) queryParams.$top = String(params.top);
    if (params?.skip) queryParams.$skip = String(params.skip);
    if (params?.select) queryParams.$select = params.select;
    if (params?.search) queryParams.$search = params.search;

    let response = await this.http.get(
      `/me/onenote/sections/${safeSegment(sectionId)}/pages`,
      {
        params: queryParams
      }
    );
    let data = response.data;

    return {
      pages: (data.value ?? []).map(mapPage),
      nextLink: data['@odata.nextLink']
    };
  }

  async getPage(pageId: string): Promise<PageResponse> {
    let response = await this.http.get(`/me/onenote/pages/${safeSegment(pageId)}`);
    return mapPage(response.data);
  }

  async getPageContent(pageId: string): Promise<string> {
    let response = await this.http.get(`/me/onenote/pages/${safeSegment(pageId)}/content`, {
      headers: { Accept: 'text/html' },
      responseType: 'text'
    });
    return response.data;
  }

  async getPagePreview(pageId: string): Promise<PagePreviewResponse> {
    let response = await this.http.get(`/me/onenote/pages/${safeSegment(pageId)}/preview`);
    return {
      previewText: response.data.previewText ?? ''
    };
  }

  async createPage(sectionId: string, htmlContent: string): Promise<PageResponse> {
    let response = await this.http.post(
      `/me/onenote/sections/${safeSegment(sectionId)}/pages`,
      htmlContent,
      {
        headers: {
          'Content-Type': 'text/html'
        }
      }
    );
    return mapPage(response.data);
  }

  async updatePageContent(
    pageId: string,
    operations: Array<{
      target: string;
      action: 'replace' | 'append' | 'delete' | 'insert' | 'prepend';
      content?: string;
      position?: 'after' | 'before';
    }>
  ): Promise<void> {
    await this.http.patch(`/me/onenote/pages/${safeSegment(pageId)}/content`, operations);
  }

  async copyPageToSection(
    pageId: string,
    destinationSectionId: string,
    groupId?: string,
    siteCollectionId?: string,
    siteId?: string
  ): Promise<CopyOperationResponse> {
    let body: Record<string, string> = {
      id: destinationSectionId
    };
    if (groupId) body.groupId = groupId;
    if (siteCollectionId) body.siteCollectionId = siteCollectionId;
    if (siteId) body.siteId = siteId;

    let response = await this.http.post(
      `/me/onenote/pages/${safeSegment(pageId)}/copyToSection`,
      body
    );
    let op = response.data;
    return {
      operationId: op.id ?? '',
      status: op.status ?? 'unknown',
      resourceLocation: op.resourceLocation,
      percentComplete: op.percentComplete,
      createdDateTime: op.createdDateTime ?? new Date().toISOString()
    };
  }

  async deletePage(pageId: string): Promise<void> {
    await this.http.delete(`/me/onenote/pages/${safeSegment(pageId)}`);
  }

  async getOperation(operationId: string): Promise<OneNoteOperationResponse> {
    let response = await this.http.get(`/me/onenote/operations/${safeSegment(operationId)}`);
    let operation = response.data;

    return {
      operationId: operation.id ?? operationId,
      status: operation.status ?? 'unknown',
      resourceId: operation.resourceId,
      resourceLocation: operation.resourceLocation,
      percentComplete: operation.percentComplete,
      createdDateTime: operation.createdDateTime ?? new Date().toISOString(),
      lastActionDateTime: operation.lastActionDateTime,
      error: operation.error
    };
  }

  // --- Search ---

  // Matches by page title only. Graph's `$search` on /me/onenote/pages would also
  // match page content, but returned inconsistent results and is not supported on
  // all tenants, so we fall back to an OData `$filter` over the title.
  async searchPages(
    query: string,
    params?: {
      sectionId?: string;
      top?: number;
      skip?: number;
      filter?: string;
    }
  ): Promise<{ pages: PageResponse[]; nextLink?: string }> {
    let escapedQuery = query.replace(/'/g, "''").toLowerCase();
    let filters = [`contains(tolower(title),'${escapedQuery}')`];
    if (params?.filter) {
      filters.push(`(${params.filter})`);
    }

    let path = params?.sectionId
      ? `/me/onenote/sections/${safeSegment(params.sectionId)}/pages`
      : '/me/onenote/pages';

    let response = await this.http.get(path, {
      params: {
        $filter: filters.join(' and '),
        ...(params?.top ? { $top: String(params.top) } : {}),
        ...(params?.skip ? { $skip: String(params.skip) } : {})
      }
    });
    let data = response.data;

    return {
      pages: (data.value ?? []).map(mapPage),
      nextLink: data['@odata.nextLink']
    };
  }

  // --- Recent Notebooks ---

  async getRecentNotebooks(includePersonalNotebooks: boolean = true): Promise<
    Array<{
      displayName: string;
      lastAccessedTime: string;
      sourceService: string;
      notebookUrl: string;
    }>
  > {
    let response = await this.http.get(
      '/me/onenote/notebooks/getRecentNotebooks(includePersonalNotebooks=' +
        includePersonalNotebooks +
        ')'
    );
    return (response.data.value ?? []).map((nb: any) => ({
      displayName: nb.displayName,
      lastAccessedTime: nb.lastAccessedTime ?? '',
      sourceService: nb.sourceService ?? '',
      notebookUrl: nb.links?.oneNoteWebUrl?.href ?? ''
    }));
  }
}
