import { encodeMicrosoftGraphSitePath } from '@slates/oauth-microsoft';
import {
  buildApiServiceError,
  createApiServiceError,
  createAuthenticatedAxios,
  createAxios,
  requestAxiosData
} from 'slates';

type SharePointClientOptions = {
  graphToken: string;
  sharepointToken?: string;
};

type RawSharePointSiteUser = {
  Id?: unknown;
  ID?: unknown;
  id?: unknown;
  LoginName?: unknown;
  loginName?: unknown;
  Email?: unknown;
  email?: unknown;
  Title?: unknown;
  title?: unknown;
};

type SharePointRestResponse = RawSharePointSiteUser & {
  d?: RawSharePointSiteUser & {
    GetByEmail?: RawSharePointSiteUser;
  };
};

type RawSharePointRestField = {
  Id?: unknown;
  InternalName?: unknown;
  StaticName?: unknown;
  Title?: unknown;
  Description?: unknown;
  TypeAsString?: unknown;
  FieldTypeKind?: unknown;
  Required?: unknown;
  ReadOnlyField?: unknown;
  Hidden?: unknown;
  DisplayFormat?: unknown;
};

type SharePointRestCollectionResponse<T> = {
  value?: T[];
  d?: {
    results?: T[];
  };
};

type SharePointRestFieldResponse = RawSharePointRestField & {
  d?: RawSharePointRestField;
};

type SharePointRestListResponse = {
  ListItemEntityTypeFullName?: unknown;
  d?: {
    ListItemEntityTypeFullName?: unknown;
  };
};

export type SharePointSiteUser = {
  id: number;
  loginName: string;
  email: string;
  displayName: string;
};

export type SharePointRestField = {
  id?: string;
  internalName: string;
  staticName?: string;
  title: string;
  description?: string;
  typeAsString: string;
  fieldTypeKind?: number;
  required?: boolean;
  readOnly: boolean;
  hidden: boolean;
  displayFormat?: number;
};

export type SharePointRestUrlFieldValue = {
  Url: string;
  Description: string;
};

let trimSlashes = (value: string) => value.replace(/^\/+|\/+$/g, '');

export let normalizeSharePointSiteUserEmail = (value: string) => {
  let email = value.trim();
  if (!email) {
    throw createApiServiceError('email is required.', {
      reason: 'sharepoint_site_user_email_required'
    });
  }

  if (email.length > 255) {
    throw createApiServiceError('email must be 255 characters or fewer.', {
      reason: 'sharepoint_site_user_email_too_long'
    });
  }

  return email;
};

export let getSharePointHostnameFromWebUrl = (webUrl: string) => {
  try {
    return new URL(webUrl).hostname;
  } catch (error) {
    throw createApiServiceError('SharePoint site webUrl is not a valid URL.', {
      reason: 'sharepoint_site_web_url_invalid',
      parent: error
    });
  }
};

let escapeODataString = (value: string) => value.replace(/'/g, "''");

let sharePointRestApiError = (error: unknown, operation = 'SharePoint REST request') =>
  buildApiServiceError(error, {
    providerLabel: 'SharePoint REST',
    reason: 'sharepoint_rest_api_error',
    operation,
    detailKeys: ['message', 'error', 'error_description', 'code', 'value'],
    nestedKeys: ['error', 'details', 'errors']
  });

let unwrapSharePointSiteUser = (data: SharePointRestResponse): RawSharePointSiteUser =>
  data.d?.GetByEmail ?? data.d ?? data;

let optionalString = (value: unknown) => (typeof value === 'string' ? value : '');

let requiredString = (value: unknown, field: string) => {
  if (typeof value === 'string' && value) return value;

  throw createApiServiceError(`SharePoint REST response did not include ${field}.`, {
    reason: 'sharepoint_rest_response_invalid'
  });
};

let mapSharePointSiteUser = (data: SharePointRestResponse): SharePointSiteUser => {
  let user = unwrapSharePointSiteUser(data);
  let rawId = user.Id ?? user.ID ?? user.id;
  let id =
    typeof rawId === 'number'
      ? rawId
      : typeof rawId === 'string'
        ? Number.parseInt(rawId, 10)
        : Number.NaN;

  if (!Number.isInteger(id)) {
    throw createApiServiceError('SharePoint REST response did not include a numeric Id.', {
      reason: 'sharepoint_rest_response_invalid'
    });
  }

  return {
    id,
    loginName: requiredString(user.LoginName ?? user.loginName, 'LoginName'),
    email: optionalString(user.Email ?? user.email),
    displayName: optionalString(user.Title ?? user.title)
  };
};

let unwrapSharePointRestCollection = <T>(data: SharePointRestCollectionResponse<T>): T[] =>
  data.value ?? data.d?.results ?? [];

let unwrapSharePointRestList = (data: SharePointRestListResponse) => data.d ?? data;

let unwrapSharePointRestField = (data: SharePointRestFieldResponse) => data.d ?? data;

let optionalBoolean = (value: unknown) => (typeof value === 'boolean' ? value : false);

let optionalNumber = (value: unknown) =>
  typeof value === 'number'
    ? value
    : typeof value === 'string'
      ? Number.parseInt(value, 10)
      : undefined;

let normalizeSharePointRestGuid = (value: string, field: string) => {
  let guid = value.trim().replace(/^\{|\}$/g, '');
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(guid)) {
    return guid;
  }

  throw createApiServiceError(`${field} must be a SharePoint list GUID for REST operations.`, {
    reason: 'sharepoint_rest_list_guid_invalid'
  });
};

let normalizeSharePointRestItemId = (value: string) => {
  let itemId = value.trim();
  if (/^\d+$/.test(itemId)) return itemId;

  throw createApiServiceError(
    'itemId must be a numeric SharePoint list item ID for SharePoint REST update operations.',
    { reason: 'sharepoint_rest_item_id_invalid' }
  );
};

let sharePointRestListPath = (listId: string) =>
  `/_api/web/lists(guid'${normalizeSharePointRestGuid(listId, 'listId')}')`;

let mapSharePointRestField = (field: RawSharePointRestField): SharePointRestField => ({
  id: optionalString(field.Id) || undefined,
  internalName: requiredString(field.InternalName, 'field InternalName'),
  staticName: optionalString(field.StaticName),
  title: optionalString(field.Title),
  description: optionalString(field.Description) || undefined,
  typeAsString: optionalString(field.TypeAsString),
  fieldTypeKind: optionalNumber(field.FieldTypeKind),
  required: typeof field.Required === 'boolean' ? field.Required : undefined,
  readOnly: optionalBoolean(field.ReadOnlyField),
  hidden: optionalBoolean(field.Hidden),
  displayFormat: optionalNumber(field.DisplayFormat)
});

let GRAPH_ORIGIN_HOST = 'graph.microsoft.com';
let GRAPH_BASE_PATH = '/v1.0';

// Continuation links (@odata.nextLink / @odata.deltaLink) are only followed on the
// Graph v1.0 host so the bearer token never leaves Microsoft Graph. Returns a
// relative path + query that is resolved against the Graph baseURL.
let resolveGraphNextLink = (rawUrl: string) => {
  let url: URL;
  try {
    url = new URL(rawUrl, `https://${GRAPH_ORIGIN_HOST}${GRAPH_BASE_PATH}/`);
  } catch {
    throw createApiServiceError(
      'The continuation token is not valid. Pass the nextLink or deltaLink value returned by the previous call unchanged.',
      { reason: 'sharepoint_page_token_invalid' }
    );
  }
  if (
    url.protocol !== 'https:' ||
    url.hostname.toLowerCase() !== GRAPH_ORIGIN_HOST ||
    url.port ||
    url.username ||
    url.password ||
    url.hash ||
    !url.pathname.startsWith(`${GRAPH_BASE_PATH}/`)
  ) {
    throw createApiServiceError(
      'The continuation token is not a Microsoft Graph v1.0 link. Pass the nextLink or deltaLink value returned by the previous call unchanged.',
      { reason: 'sharepoint_page_token_invalid' }
    );
  }
  return url.pathname.slice(GRAPH_BASE_PATH.length) + url.search;
};

let followGraphCollection = (link: string, collection: string) => {
  let relative = resolveGraphNextLink(link);
  let path: string;
  try {
    path = decodeURIComponent(relative.split('?')[0] ?? '');
  } catch {
    path = '';
  }
  if (path.toLowerCase() !== collection.toLowerCase()) {
    throw createApiServiceError(
      'The continuation does not belong to the selected SharePoint resource.',
      {
        reason: 'sharepoint_continuation_scope_mismatch'
      }
    );
  }
  return relative;
};

export let validateListDeltaLink = (link: string, siteId: string, listId: string) =>
  followGraphCollection(link, `/sites/${siteId}/lists/${listId}/items/delta`);

let hasControlChars = (value: string): boolean => {
  for (let i = 0; i < value.length; i++) {
    let code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
};

// Single-segment Graph IDs. Commas stay literal because composite site IDs look like
// "host,siteCollectionGuid,webGuid". Values that could change the path are rejected.
let encodePathSegment = (value: string, label = 'path segment') => {
  let text = String(value);
  if (!text || text === '.' || text === '..' || /[/\\]/.test(text) || hasControlChars(text)) {
    throw createApiServiceError(`${label} is not a valid Microsoft Graph identifier.`, {
      reason: 'sharepoint_path_segment_invalid'
    });
  }
  return encodeURIComponent(text).replace(/%2C/gi, ',');
};

// Microsoft Graph requires RFC 3986 percent-encoding of drive path segments
// (for example spaces and "#"). Encode each segment; "/" separators stay as-is.
// https://learn.microsoft.com/en-us/graph/onedrive-addressing-driveitems#path-encoding
let encodeDrivePath = (path: string) =>
  trimSlashes(path)
    .split('/')
    .filter(Boolean)
    .map(segment => {
      if (segment === '.' || segment === '..' || hasControlChars(segment)) {
        throw createApiServiceError(
          'Drive path cannot contain "." or ".." segments or control characters.'
        );
      }

      return encodeURIComponent(segment);
    })
    .join('/');

let buildRootUploadPath = (driveId: string, parentPath: string, fileName: string) => {
  let encodedParentPath = encodeDrivePath(parentPath);
  let encodedFileName = encodeURIComponent(fileName);
  let relativePath = encodedParentPath
    ? `${encodedParentPath}/${encodedFileName}`
    : encodedFileName;
  return `/drives/${encodePathSegment(driveId, 'driveId')}/root:/${relativePath}:/content`;
};

let getLocationHeader = (headers: any) =>
  headers?.location ??
  headers?.Location ??
  headers?.get?.('location') ??
  headers?.get?.('Location');

export class SharePointClient {
  private http: ReturnType<typeof createAxios>;
  private sharepointToken?: string;

  constructor(options: string | SharePointClientOptions) {
    let graphToken = typeof options === 'string' ? options : options.graphToken;
    this.sharepointToken =
      typeof options === 'string' ? undefined : options.sharepointToken?.trim();
    this.http = createAxios({
      baseURL: 'https://graph.microsoft.com/v1.0',
      allowAbsoluteUrls: false,
      headers: {
        Authorization: `Bearer ${graphToken}`,
        Accept: 'application/json',
        'Content-Type': 'application/json'
      }
    });
  }

  private sharepointHttp(siteWebUrl: string) {
    if (!this.sharepointToken) {
      throw createApiServiceError(
        'SharePoint REST access token is missing. Reconnect SharePoint auth so site user lookups can use the SharePoint REST API.',
        { reason: 'sharepoint_rest_token_missing' }
      );
    }

    let siteUrl: URL;
    try {
      siteUrl = new URL(siteWebUrl);
    } catch (error) {
      throw createApiServiceError('SharePoint site webUrl is not a valid URL.', {
        parent: error
      });
    }

    if (siteUrl.protocol !== 'https:') {
      throw createApiServiceError('SharePoint site webUrl must use HTTPS.');
    }

    return createAuthenticatedAxios({
      baseURL: siteWebUrl.replace(/\/+$/, ''),
      allowAbsoluteUrls: false,
      authHeader: { value: `Bearer ${this.sharepointToken}` },
      headers: {
        Accept: 'application/json;odata=nometadata'
      },
      errorAdapter: error => sharePointRestApiError(error)
    });
  }

  // ─── Sites ──────────────────────────────────────────────────────

  async getSite(siteId: string) {
    let response = await this.http.get(`/sites/${encodePathSegment(siteId, 'siteId')}`);
    return response.data as any;
  }

  async getSiteByHostnameAndPath(hostname: string, path?: string) {
    let host = encodePathSegment(hostname, 'hostname');
    let encodedPath = path ? encodeMicrosoftGraphSitePath(path) : '';
    let url = encodedPath ? `/sites/${host}:/${encodedPath}` : `/sites/${host}`;
    let response = await this.http.get(url);
    return response.data as any;
  }

  async searchSites(query: string, nextLink?: string) {
    let response = nextLink
      ? await this.http.get(followGraphCollection(nextLink, '/sites'))
      : await this.http.get('/sites', { params: { search: query } });
    return response.data as any;
  }

  async getRootSite() {
    let response = await this.http.get('/sites/root');
    return response.data as any;
  }

  async listSubsites(siteId: string) {
    let response = await this.http.get(`/sites/${encodePathSegment(siteId, 'siteId')}/sites`);
    return response.data as any;
  }

  async getSiteUserByEmail(siteWebUrl: string, email: string) {
    let normalizedEmail = normalizeSharePointSiteUserEmail(email);
    let encodedEmail = encodeURIComponent(escapeODataString(normalizedEmail));
    let data = await requestAxiosData<SharePointRestResponse>(
      'get SharePoint site user by email',
      () =>
        this.sharepointHttp(siteWebUrl).get(
          `/_api/web/siteusers/GetByEmail('${encodedEmail}')`
        ),
      error => sharePointRestApiError(error, 'get SharePoint site user by email')
    );

    return mapSharePointSiteUser(data);
  }

  // ─── Drives (Document Libraries) ───────────────────────────────

  async listDrives(siteId: string) {
    let response = await this.http.get(`/sites/${encodePathSegment(siteId, 'siteId')}/drives`);
    return response.data as any;
  }

  async getDrive(driveId: string) {
    let response = await this.http.get(`/drives/${encodePathSegment(driveId, 'driveId')}`);
    return response.data as any;
  }

  async getDefaultDrive(siteId: string) {
    let response = await this.http.get(`/sites/${encodePathSegment(siteId, 'siteId')}/drive`);
    return response.data as any;
  }

  // ─── Drive Items (Files & Folders) ─────────────────────────────

  async listDriveItems(driveId: string, folderId?: string) {
    let path = folderId
      ? `/drives/${encodePathSegment(driveId, 'driveId')}/items/${encodePathSegment(folderId, 'folderId')}/children`
      : `/drives/${encodePathSegment(driveId, 'driveId')}/root/children`;
    let response = await this.http.get(path);
    return response.data as any;
  }

  async getDriveItem(driveId: string, itemId: string) {
    let response = await this.http.get(
      `/drives/${encodePathSegment(driveId, 'driveId')}/items/${encodePathSegment(itemId, 'itemId')}`
    );
    return response.data as any;
  }

  async getDriveItemByPath(driveId: string, itemPath: string) {
    let encodedPath = encodeDrivePath(itemPath);
    let response = await this.http.get(
      encodedPath
        ? `/drives/${encodePathSegment(driveId, 'driveId')}/root:/${encodedPath}`
        : `/drives/${encodePathSegment(driveId, 'driveId')}/root`
    );
    return response.data as any;
  }

  async createFolder(driveId: string, parentId: string, name: string) {
    let path =
      parentId === 'root'
        ? `/drives/${encodePathSegment(driveId, 'driveId')}/root/children`
        : `/drives/${encodePathSegment(driveId, 'driveId')}/items/${encodePathSegment(parentId, 'parentId')}/children`;
    let response = await this.http.post(path, {
      name,
      folder: {},
      '@microsoft.graph.conflictBehavior': 'rename'
    });
    return response.data as any;
  }

  async uploadSmallFile(
    driveId: string,
    parentPath: string,
    fileName: string,
    content: string
  ) {
    let response = await this.http.put(
      buildRootUploadPath(driveId, parentPath, fileName),
      content,
      {
        headers: { 'Content-Type': 'application/octet-stream' }
      }
    );
    return response.data as any;
  }

  async uploadSmallFileToFolder(
    driveId: string,
    folderId: string,
    fileName: string,
    content: string
  ) {
    let response = await this.http.put(
      `/drives/${encodePathSegment(driveId, 'driveId')}/items/${encodePathSegment(folderId, 'folderId')}:/${encodeURIComponent(fileName)}:/content`,
      content,
      {
        headers: { 'Content-Type': 'application/octet-stream' }
      }
    );
    return response.data as any;
  }

  async getFileContent(driveId: string, itemId: string) {
    let response = await this.http.get(
      `/drives/${encodePathSegment(driveId, 'driveId')}/items/${encodePathSegment(itemId, 'itemId')}/content`,
      {
        responseType: 'text'
      }
    );
    return response.data as string;
  }

  async getFileDownloadUrl(driveId: string, itemId: string) {
    let response = await this.http.get(
      `/drives/${encodePathSegment(driveId, 'driveId')}/items/${encodePathSegment(itemId, 'itemId')}`
    );
    let data = response.data as any;
    return data['@microsoft.graph.downloadUrl'] as string;
  }

  async deleteDriveItem(driveId: string, itemId: string) {
    await this.http.delete(
      `/drives/${encodePathSegment(driveId, 'driveId')}/items/${encodePathSegment(itemId, 'itemId')}`
    );
  }

  async moveDriveItem(driveId: string, itemId: string, newParentId: string, newName?: string) {
    let body: any = {
      parentReference: { id: newParentId }
    };
    if (newName) {
      body.name = newName;
    }
    let response = await this.http.patch(
      `/drives/${encodePathSegment(driveId, 'driveId')}/items/${encodePathSegment(itemId, 'itemId')}`,
      body
    );
    return response.data as any;
  }

  async copyDriveItem(
    driveId: string,
    itemId: string,
    newParentDriveId: string,
    newParentId: string,
    newName?: string,
    conflictBehavior?: 'fail' | 'replace' | 'rename'
  ) {
    let body: any = {
      parentReference: {
        driveId: newParentDriveId,
        id: newParentId
      }
    };
    if (newName) {
      body.name = newName;
    }
    // Graph resolves copy naming conflicts via a query parameter; the default
    // behavior is "fail" (reported asynchronously through the monitor URL).
    let query = conflictBehavior
      ? `?@microsoft.graph.conflictBehavior=${conflictBehavior}`
      : '';
    let response = await this.http.post(
      `/drives/${encodePathSegment(driveId, 'driveId')}/items/${encodePathSegment(itemId, 'itemId')}/copy${query}`,
      body
    );
    return {
      copyMonitorUrl: getLocationHeader(response.headers)
    };
  }

  async renameDriveItem(driveId: string, itemId: string, newName: string) {
    let response = await this.http.patch(
      `/drives/${encodePathSegment(driveId, 'driveId')}/items/${encodePathSegment(itemId, 'itemId')}`,
      {
        name: newName
      }
    );
    return response.data as any;
  }

  async listDriveItemVersions(driveId: string, itemId: string) {
    let response = await this.http.get(
      `/drives/${encodePathSegment(driveId, 'driveId')}/items/${encodePathSegment(itemId, 'itemId')}/versions`
    );
    return response.data as any;
  }

  async searchDriveItems(driveId: string, query: string) {
    let response = await this.http.get(
      `/drives/${encodePathSegment(driveId, 'driveId')}/root/search(q='${encodeURIComponent(query.replace(/'/g, "''"))}')`
    );
    return response.data as any;
  }

  // ─── Lists ──────────────────────────────────────────────────────

  async listLists(siteId: string, nextLink?: string) {
    let response = await this.http.get(
      nextLink
        ? followGraphCollection(nextLink, `/sites/${siteId}/lists`)
        : `/sites/${encodePathSegment(siteId, 'siteId')}/lists`
    );
    return response.data as any;
  }

  async getList(siteId: string, listId: string) {
    let response = await this.http.get(
      `/sites/${encodePathSegment(siteId, 'siteId')}/lists/${encodePathSegment(listId, 'listId')}`,
      {
        params: { expand: 'columns' }
      }
    );
    return response.data as any;
  }

  async createList(
    siteId: string,
    displayName: string,
    template: string,
    columns?: Array<{ name: string; type: string; description?: string }>
  ) {
    let body: any = {
      displayName,
      list: { template }
    };
    if (columns && columns.length > 0) {
      body.columns = columns.map(col => {
        let colDef: any = {
          name: col.name,
          description: col.description
        };
        switch (col.type) {
          case 'text':
            colDef.text = {};
            break;
          case 'number':
            colDef.number = {};
            break;
          case 'boolean':
            colDef.boolean = {};
            break;
          case 'dateTime':
            colDef.dateTime = {};
            break;
          case 'choice':
            colDef.choice = {};
            break;
          case 'currency':
            colDef.currency = {};
            break;
          default:
            colDef.text = {};
        }
        return colDef;
      });
    }
    let response = await this.http.post(
      `/sites/${encodePathSegment(siteId, 'siteId')}/lists`,
      body
    );
    return response.data as any;
  }

  async updateList(
    siteId: string,
    listId: string,
    updates: { displayName?: string; description?: string }
  ) {
    let response = await this.http.patch(
      `/sites/${encodePathSegment(siteId, 'siteId')}/lists/${encodePathSegment(listId, 'listId')}`,
      updates
    );
    return response.data as any;
  }

  async deleteList(siteId: string, listId: string) {
    await this.http.delete(
      `/sites/${encodePathSegment(siteId, 'siteId')}/lists/${encodePathSegment(listId, 'listId')}`
    );
  }

  // ─── List Items ─────────────────────────────────────────────────

  async listListItems(
    siteId: string,
    listId: string,
    params?: {
      expand?: string;
      top?: number;
      filter?: string;
      orderby?: string;
      skipToken?: string;
      allowUnindexedQuery?: boolean;
    }
  ) {
    let headers: Record<string, string> = {};
    if (params?.allowUnindexedQuery) {
      headers.Prefer = 'HonorNonIndexedQueriesWarningMayFailRandomly';
    }

    if (params?.skipToken) {
      let response = await this.http.get(resolveGraphNextLink(params.skipToken), { headers });
      return response.data as any;
    }

    let queryParams: any = {};
    if (params?.expand) queryParams.$expand = params.expand;
    if (params?.top) queryParams.$top = params.top;
    if (params?.filter) queryParams.$filter = params.filter;
    if (params?.orderby) queryParams.$orderby = params.orderby;

    let response = await this.http.get(
      `/sites/${encodePathSegment(siteId, 'siteId')}/lists/${encodePathSegment(listId, 'listId')}/items`,
      {
        params: queryParams,
        headers
      }
    );
    return response.data as any;
  }

  async getListItem(siteId: string, listId: string, itemId: string) {
    let response = await this.http.get(
      `/sites/${encodePathSegment(siteId, 'siteId')}/lists/${encodePathSegment(listId, 'listId')}/items/${encodePathSegment(itemId, 'itemId')}`,
      {
        params: { expand: 'fields' }
      }
    );
    return response.data as any;
  }

  async createListItem(siteId: string, listId: string, fields: Record<string, any>) {
    let response = await this.http.post(
      `/sites/${encodePathSegment(siteId, 'siteId')}/lists/${encodePathSegment(listId, 'listId')}/items`,
      {
        fields
      }
    );
    return response.data as any;
  }

  async updateListItem(
    siteId: string,
    listId: string,
    itemId: string,
    fields: Record<string, any>
  ) {
    let response = await this.http.patch(
      `/sites/${encodePathSegment(siteId, 'siteId')}/lists/${encodePathSegment(listId, 'listId')}/items/${encodePathSegment(itemId, 'itemId')}/fields`,
      fields
    );
    return response.data as any;
  }

  async deleteListItem(siteId: string, listId: string, itemId: string) {
    await this.http.delete(
      `/sites/${encodePathSegment(siteId, 'siteId')}/lists/${encodePathSegment(listId, 'listId')}/items/${encodePathSegment(itemId, 'itemId')}`
    );
  }

  async getSharePointRestListItemEntityType(siteWebUrl: string, listId: string) {
    let data = await requestAxiosData<SharePointRestListResponse>(
      'get SharePoint list REST metadata',
      () =>
        this.sharepointHttp(siteWebUrl).get(
          `${sharePointRestListPath(listId)}?$select=ListItemEntityTypeFullName`
        ),
      error => sharePointRestApiError(error, 'get SharePoint list REST metadata')
    );
    let list = unwrapSharePointRestList(data);

    return requiredString(list.ListItemEntityTypeFullName, 'ListItemEntityTypeFullName');
  }

  async listSharePointRestFields(siteWebUrl: string, listId: string) {
    let data = await requestAxiosData<
      SharePointRestCollectionResponse<RawSharePointRestField>
    >(
      'list SharePoint REST fields',
      () =>
        this.sharepointHttp(siteWebUrl).get(
          `${sharePointRestListPath(listId)}/fields?$select=Id,InternalName,StaticName,Title,Description,TypeAsString,FieldTypeKind,Required,ReadOnlyField,Hidden,DisplayFormat`
        ),
      error => sharePointRestApiError(error, 'list SharePoint REST fields')
    );

    return unwrapSharePointRestCollection(data).map(mapSharePointRestField);
  }

  async createSharePointRestUrlField(
    siteWebUrl: string,
    listId: string,
    column: {
      name: string;
      description?: string;
      required?: boolean;
      isPicture?: boolean;
    }
  ) {
    let body: Record<string, unknown> = {
      __metadata: { type: 'SP.FieldUrl' },
      Title: column.name,
      FieldTypeKind: 11,
      Required: column.required ?? false,
      DisplayFormat: column.isPicture ? 1 : 0
    };
    if (column.description !== undefined) body.Description = column.description;

    let data = await requestAxiosData<SharePointRestFieldResponse>(
      'create SharePoint URL field',
      () =>
        this.sharepointHttp(siteWebUrl).post(
          `${sharePointRestListPath(listId)}/fields`,
          body,
          {
            headers: {
              Accept: 'application/json;odata=verbose',
              'Content-Type': 'application/json;odata=verbose'
            }
          }
        ),
      error => sharePointRestApiError(error, 'create SharePoint URL field')
    );

    return mapSharePointRestField(unwrapSharePointRestField(data));
  }

  async updateSharePointRestListItemUrlFields(
    siteWebUrl: string,
    listId: string,
    itemId: string,
    fields: Record<string, SharePointRestUrlFieldValue>
  ) {
    let entityType = await this.getSharePointRestListItemEntityType(siteWebUrl, listId);
    let body: Record<string, unknown> = {
      __metadata: { type: entityType }
    };

    for (let [fieldName, fieldValue] of Object.entries(fields)) {
      body[fieldName] = {
        __metadata: { type: 'SP.FieldUrlValue' },
        ...fieldValue
      };
    }

    await requestAxiosData(
      'update SharePoint list item URL fields',
      () =>
        this.sharepointHttp(siteWebUrl).post(
          `${sharePointRestListPath(listId)}/items(${normalizeSharePointRestItemId(itemId)})`,
          body,
          {
            headers: {
              Accept: 'application/json;odata=verbose',
              'Content-Type': 'application/json;odata=verbose',
              'If-Match': '*',
              'X-HTTP-Method': 'MERGE'
            }
          }
        ),
      error => sharePointRestApiError(error, 'update SharePoint list item URL fields')
    );
  }

  // ─── List Columns ───────────────────────────────────────────────

  async listColumns(siteId: string, listId: string) {
    let response = await this.http.get(
      `/sites/${encodePathSegment(siteId, 'siteId')}/lists/${encodePathSegment(listId, 'listId')}/columns`
    );
    return response.data as any;
  }

  async createColumn(
    siteId: string,
    listId: string,
    column: {
      name: string;
      description?: string;
      type: string;
      required?: boolean;
      choices?: string[];
      isPicture?: boolean;
    }
  ) {
    let body: any = {
      name: column.name,
      description: column.description,
      required: column.required
    };

    switch (column.type) {
      case 'text':
        body.text = {};
        break;
      case 'number':
        body.number = {};
        break;
      case 'boolean':
        body.boolean = {};
        break;
      case 'dateTime':
        body.dateTime = { format: 'dateOnly' };
        break;
      case 'choice':
        body.choice = { choices: column.choices || [] };
        break;
      case 'currency':
        body.currency = {};
        break;
      case 'personOrGroup':
        body.personOrGroup = {};
        break;
      case 'hyperlinkOrPicture':
        body.hyperlinkOrPicture = { isPicture: column.isPicture ?? false };
        break;
      default:
        body.text = {};
    }

    let response = await this.http.post(
      `/sites/${encodePathSegment(siteId, 'siteId')}/lists/${encodePathSegment(listId, 'listId')}/columns`,
      body
    );
    return response.data as any;
  }

  async deleteColumn(siteId: string, listId: string, columnId: string) {
    await this.http.delete(
      `/sites/${encodePathSegment(siteId, 'siteId')}/lists/${encodePathSegment(listId, 'listId')}/columns/${encodePathSegment(columnId, 'columnId')}`
    );
  }

  async updateColumn(
    siteId: string,
    listId: string,
    columnId: string,
    updates: { description?: string; required?: boolean }
  ) {
    let response = await this.http.patch(
      `/sites/${encodePathSegment(siteId, 'siteId')}/lists/${encodePathSegment(listId, 'listId')}/columns/${encodePathSegment(columnId, 'columnId')}`,
      updates
    );
    return response.data as any;
  }

  // ─── Permissions ────────────────────────────────────────────────

  async listSitePermissions(siteId: string) {
    let response = await this.http.get(
      `/sites/${encodePathSegment(siteId, 'siteId')}/permissions`
    );
    return response.data as any;
  }

  async getDriveItemPermissions(driveId: string, itemId: string) {
    let response = await this.http.get(
      `/drives/${encodePathSegment(driveId, 'driveId')}/items/${encodePathSegment(itemId, 'itemId')}/permissions`
    );
    return response.data as any;
  }

  async createSharingLink(
    driveId: string,
    itemId: string,
    type: string,
    scope: string,
    expirationDateTime?: string,
    password?: string
  ) {
    let body: any = { type, scope };
    if (expirationDateTime) body.expirationDateTime = expirationDateTime;
    if (password) body.password = password;

    let response = await this.http.post(
      `/drives/${encodePathSegment(driveId, 'driveId')}/items/${encodePathSegment(itemId, 'itemId')}/createLink`,
      body
    );
    return response.data as any;
  }

  async inviteToItem(
    driveId: string,
    itemId: string,
    recipients: Array<{ email: string }>,
    roles: string[],
    message?: string,
    requireSignIn?: boolean,
    sendInvitation?: boolean
  ) {
    let body: any = {
      recipients: recipients.map(r => ({ email: r.email })),
      roles,
      requireSignIn: requireSignIn ?? true,
      sendInvitation: sendInvitation ?? true
    };
    if (message) body.message = message;

    let response = await this.http.post(
      `/drives/${encodePathSegment(driveId, 'driveId')}/items/${encodePathSegment(itemId, 'itemId')}/invite`,
      body
    );
    return response.data as any;
  }

  async deletePermission(driveId: string, itemId: string, permissionId: string) {
    await this.http.delete(
      `/drives/${encodePathSegment(driveId, 'driveId')}/items/${encodePathSegment(itemId, 'itemId')}/permissions/${encodePathSegment(permissionId, 'permissionId')}`
    );
  }

  // ─── Content Types ──────────────────────────────────────────────

  async listContentTypes(siteId: string) {
    let response = await this.http.get(
      `/sites/${encodePathSegment(siteId, 'siteId')}/contentTypes`
    );
    return response.data as any;
  }

  async getContentType(siteId: string, contentTypeId: string) {
    let response = await this.http.get(
      `/sites/${encodePathSegment(siteId, 'siteId')}/contentTypes/${encodePathSegment(contentTypeId, 'contentTypeId')}`
    );
    return response.data as any;
  }

  async listSiteColumns(siteId: string) {
    let response = await this.http.get(
      `/sites/${encodePathSegment(siteId, 'siteId')}/columns`
    );
    return response.data as any;
  }

  // ─── Search ─────────────────────────────────────────────────────

  async search(query: string, entityTypes: string[], from?: number, size?: number) {
    let body: any = {
      requests: [
        {
          entityTypes,
          query: { queryString: query },
          from: from || 0,
          size: size || 25
        }
      ]
    };

    let response = await this.http.post('/search/query', body);
    return response.data as any;
  }

  // ─── Subscriptions (Graph Change Notifications) ─────────────────

  async createSubscription(
    resource: string,
    changeType: string,
    notificationUrl: string,
    expirationDateTime: string,
    clientState?: string
  ) {
    let body: any = {
      changeType,
      notificationUrl,
      resource,
      expirationDateTime
    };
    if (clientState) body.clientState = clientState;

    let response = await this.http.post('/subscriptions', body);
    return response.data as any;
  }

  async updateSubscription(subscriptionId: string, expirationDateTime: string) {
    let response = await this.http.patch(
      `/subscriptions/${encodePathSegment(subscriptionId, 'subscriptionId')}`,
      {
        expirationDateTime
      }
    );
    return response.data as any;
  }

  async deleteSubscription(subscriptionId: string) {
    await this.http.delete(
      `/subscriptions/${encodePathSegment(subscriptionId, 'subscriptionId')}`
    );
  }

  async getSubscription(subscriptionId: string) {
    let response = await this.http.get(
      `/subscriptions/${encodePathSegment(subscriptionId, 'subscriptionId')}`
    );
    return response.data as any;
  }

  // ─── Delta Queries ──────────────────────────────────────────────

  async getDelta(driveId: string, deltaToken?: string) {
    let url = deltaToken
      ? resolveGraphNextLink(deltaToken)
      : `/drives/${encodePathSegment(driveId, 'driveId')}/root/delta`;
    let response = await this.http.get(url);
    return response.data as any;
  }

  async getListItemsDelta(
    siteId: string,
    listId: string,
    deltaToken?: string
  ): Promise<unknown> {
    let url = deltaToken
      ? validateListDeltaLink(deltaToken, siteId, listId)
      : `/sites/${encodePathSegment(siteId, 'siteId')}/lists/${encodePathSegment(listId, 'listId')}/items/delta`;
    let response = await this.http.get(
      url,
      deltaToken
        ? undefined
        : {
            params: { token: 'latest', $top: 100, $expand: 'fields($select=Title)' }
          }
    );
    return response.data;
  }

  async getCurrentUser(): Promise<unknown> {
    let response = await this.http.get('/me', { params: { $select: 'id' } });
    return response.data;
  }
}
