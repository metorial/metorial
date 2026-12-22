import { buildMicrosoftGraphUploadBody } from '@slates/oauth-microsoft';
import { createApiServiceError, createAxios } from 'slates';

export interface DriveItem {
  id: string;
  name: string;
  size: number;
  webUrl: string;
  createdDateTime: string;
  lastModifiedDateTime: string;
  createdBy?: { user?: { displayName?: string; id?: string; email?: string } };
  lastModifiedBy?: { user?: { displayName?: string; id?: string; email?: string } };
  parentReference?: {
    driveId?: string;
    driveType?: string;
    id?: string;
    path?: string;
  };
  folder?: { childCount: number };
  file?: { mimeType: string; hashes?: Record<string, string> };
  image?: Record<string, any>;
  audio?: Record<string, any>;
  video?: Record<string, any>;
  photo?: Record<string, any>;
  [key: string]: any;
}

export interface Drive {
  id: string;
  name: string;
  driveType: string;
  webUrl: string;
  owner?: {
    user?: { displayName?: string; id?: string; email?: string };
    group?: { displayName?: string; id?: string };
  };
  quota?: {
    total: number;
    used: number;
    remaining: number;
    deleted: number;
    state: string;
  };
  createdDateTime?: string;
  lastModifiedDateTime?: string;
}

export interface Permission {
  id: string;
  roles: string[];
  grantedTo?: { user?: { displayName?: string; id?: string; email?: string } };
  grantedToIdentities?: Array<{
    user?: { displayName?: string; id?: string; email?: string };
  }>;
  grantedToV2?: Record<string, any>;
  link?: { type: string; scope: string; webUrl: string };
  invitation?: { email?: string };
  shareId?: string;
  expirationDateTime?: string;
}

export interface SharingLink {
  id: string;
  roles: string[];
  link: { type: string; scope: string; webUrl: string };
  expirationDateTime?: string;
}

export interface SubscriptionResponse {
  id: string;
  resource: string;
  changeType: string;
  clientState: string;
  notificationUrl: string;
  expirationDateTime: string;
}

let GRAPH_ORIGIN = 'https://graph.microsoft.com';
let GRAPH_BASE_PATH = '/v1.0';

let hasControlChars = (value: string) => {
  for (let i = 0; i < value.length; i++) {
    let code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
};

let isUnsafeSegment = (value: string) =>
  value === '' ||
  value === '.' ||
  value === '..' ||
  value.includes('\\') ||
  hasControlChars(value);

let invalidPathError = (message: string) =>
  createApiServiceError(message, { reason: 'onedrive_invalid_path_segment' });

let safeSegment = (value: string) => {
  if (typeof value !== 'string' || value.includes('/') || isUnsafeSegment(value)) {
    throw invalidPathError('Invalid path segment.');
  }
  return encodeURIComponent(value);
};

// Encodes a drive item path segment by segment, preserving "/" separators.
let encodeItemPath = (path: string) => {
  let trimmed = path.replace(/^\/+/, '').replace(/\/+$/, '');
  if (!trimmed) return '';
  let segments = trimmed.split('/');
  if (segments.some(isUnsafeSegment)) {
    throw invalidPathError('Invalid item path.');
  }
  return segments.map(segment => `/${encodeURIComponent(segment)}`).join('');
};

// Only follow pagination/delta links on Microsoft Graph; returns a path relative to the base URL.
let toRelativeGraphPath = (link: string) => {
  let parsed: URL;
  try {
    parsed = new URL(link, `${GRAPH_ORIGIN}${GRAPH_BASE_PATH}/`);
  } catch {
    throw createApiServiceError('Microsoft Graph returned an invalid link.', {
      reason: 'onedrive_invalid_link'
    });
  }
  if (
    parsed.origin !== GRAPH_ORIGIN ||
    parsed.username ||
    parsed.password ||
    parsed.hash ||
    !parsed.pathname.startsWith(`${GRAPH_BASE_PATH}/`)
  ) {
    throw createApiServiceError('Refusing to follow a link outside of Microsoft Graph.', {
      reason: 'onedrive_invalid_link'
    });
  }
  return parsed.pathname.slice(GRAPH_BASE_PATH.length) + parsed.search;
};

export let validateDriveDeltaLink = (link: string, driveId: string) => {
  let path = toRelativeGraphPath(link);
  // Graph may percent-encode the drive ID, change its case, or use the OData key form.
  let endpoint = (path.split('?')[0] ?? '')
    .replace(/%21/gi, '!')
    .replace(/^\/drives\('([^'/]+)'\)/i, '/drives/$1')
    .toLowerCase();
  let drivePaths = [
    '/me/drive',
    `/drives/${safeSegment(driveId).replace(/%21/gi, '!').toLowerCase()}`
  ];
  if (
    !drivePaths.some(drive =>
      [`${drive}/delta`, `${drive}/root/delta`].some(
        prefix =>
          endpoint === prefix ||
          (endpoint.startsWith(prefix) && /^\([^/]+\)$/.test(endpoint.slice(prefix.length)))
      )
    )
  ) {
    throw createApiServiceError(
      'The continuation does not belong to this OneDrive delta feed.',
      {
        reason: 'onedrive_delta_link_invalid'
      }
    );
  }
  return path;
};

export class Client {
  private api: ReturnType<typeof createAxios>;

  constructor(config: { token: string }) {
    this.api = createAxios({
      baseURL: 'https://graph.microsoft.com/v1.0',
      allowAbsoluteUrls: false,
      headers: {
        Authorization: `Bearer ${config.token}`
      }
    });
  }

  // --- Drive operations ---

  async listDrives(): Promise<Drive[]> {
    let response = await this.api.get('/me/drives');
    return response.data.value;
  }

  async getDrive(driveId?: string): Promise<Drive> {
    let path = driveId ? `/drives/${safeSegment(driveId)}` : '/me/drive';
    let response = await this.api.get(path);
    return response.data;
  }

  // --- Item operations ---

  async listChildren(opts: {
    driveId?: string;
    itemId?: string;
    itemPath?: string;
    top?: number;
    skipToken?: string;
    orderBy?: string;
    filter?: string;
    select?: string[];
  }): Promise<{ items: DriveItem[]; nextLink?: string }> {
    let path = this.buildItemPath(opts.driveId, opts.itemId, opts.itemPath, '/children');

    let params: Record<string, string> = {};
    if (opts.top) params.$top = String(opts.top);
    if (opts.skipToken) params.$skiptoken = opts.skipToken;
    if (opts.orderBy) params.$orderby = opts.orderBy;
    if (opts.filter) params.$filter = opts.filter;
    if (opts.select?.length) params.$select = opts.select.join(',');

    let response = await this.api.get(path, { params });
    return {
      items: response.data.value,
      nextLink: response.data['@odata.nextLink']
    };
  }

  async getItem(opts: {
    driveId?: string;
    itemId?: string;
    itemPath?: string;
    select?: string[];
  }): Promise<DriveItem> {
    let path = this.buildItemPath(opts.driveId, opts.itemId, opts.itemPath);

    let params: Record<string, string> = {};
    if (opts.select?.length) params.$select = opts.select.join(',');

    let response = await this.api.get(path, { params });
    return response.data;
  }

  async getItemContent(opts: {
    driveId?: string;
    itemId?: string;
    itemPath?: string;
    format?: string;
  }): Promise<{ downloadUrl: string }> {
    let path = this.buildItemPath(opts.driveId, opts.itemId, opts.itemPath, '/content');

    let params: Record<string, string> = {};
    if (opts.format) params.format = opts.format;

    let response = await this.api.get(path, {
      params,
      maxRedirects: 0,
      validateStatus: (status: number) => status >= 200 && status < 400
    });

    let downloadUrl = response.headers.location || response.request?.responseURL || '';
    return { downloadUrl };
  }

  async uploadSmallFile(opts: {
    driveId?: string;
    parentId?: string;
    parentPath?: string;
    fileName: string;
    content: string;
    contentType?: string;
    conflictBehavior?: 'rename' | 'replace' | 'fail';
  }): Promise<DriveItem> {
    let basePath: string;
    if (opts.parentPath) {
      let drivePart = opts.driveId ? `/drives/${safeSegment(opts.driveId)}` : '/me/drive';
      basePath = `${drivePart}/root:${encodeItemPath(opts.parentPath)}/${safeSegment(opts.fileName)}:/content`;
    } else if (opts.parentId) {
      let drivePart = opts.driveId ? `/drives/${safeSegment(opts.driveId)}` : '/me/drive';
      basePath = `${drivePart}/items/${safeSegment(opts.parentId)}:/${safeSegment(opts.fileName)}:/content`;
    } else {
      let drivePart = opts.driveId ? `/drives/${safeSegment(opts.driveId)}` : '/me/drive';
      basePath = `${drivePart}/root:/${safeSegment(opts.fileName)}:/content`;
    }

    let params: Record<string, string> = {};
    if (opts.conflictBehavior)
      params['@microsoft.graph.conflictBehavior'] = opts.conflictBehavior;

    let response = await this.api.put(
      basePath,
      buildMicrosoftGraphUploadBody(opts.fileName, opts.content, opts.contentType),
      {
        params,
        headers: {
          'Content-Type': opts.contentType || 'application/octet-stream'
        }
      }
    );

    return response.data;
  }

  async createUploadSession(opts: {
    driveId?: string;
    parentId?: string;
    parentPath?: string;
    fileName: string;
    conflictBehavior?: 'rename' | 'replace' | 'fail';
  }): Promise<{ uploadUrl: string; expirationDateTime: string }> {
    let basePath: string;
    if (opts.parentPath) {
      let drivePart = opts.driveId ? `/drives/${safeSegment(opts.driveId)}` : '/me/drive';
      basePath = `${drivePart}/root:${encodeItemPath(opts.parentPath)}/${safeSegment(opts.fileName)}:/createUploadSession`;
    } else if (opts.parentId) {
      let drivePart = opts.driveId ? `/drives/${safeSegment(opts.driveId)}` : '/me/drive';
      basePath = `${drivePart}/items/${safeSegment(opts.parentId)}:/${safeSegment(opts.fileName)}:/createUploadSession`;
    } else {
      let drivePart = opts.driveId ? `/drives/${safeSegment(opts.driveId)}` : '/me/drive';
      basePath = `${drivePart}/root:/${safeSegment(opts.fileName)}:/createUploadSession`;
    }

    let body: Record<string, any> = {};
    if (opts.conflictBehavior) {
      body.item = { '@microsoft.graph.conflictBehavior': opts.conflictBehavior };
    }

    let response = await this.api.post(basePath, body);
    return {
      uploadUrl: response.data.uploadUrl,
      expirationDateTime: response.data.expirationDateTime
    };
  }

  async createFolder(opts: {
    driveId?: string;
    parentId?: string;
    parentPath?: string;
    folderName: string;
    conflictBehavior?: 'rename' | 'replace' | 'fail';
  }): Promise<DriveItem> {
    let path = this.buildItemPath(opts.driveId, opts.parentId, opts.parentPath, '/children');

    let body: Record<string, any> = {
      name: opts.folderName,
      folder: {}
    };
    if (opts.conflictBehavior) {
      body['@microsoft.graph.conflictBehavior'] = opts.conflictBehavior;
    }

    let response = await this.api.post(path, body);
    return response.data;
  }

  async copyItem(opts: {
    driveId?: string;
    itemId?: string;
    itemPath?: string;
    destinationDriveId?: string;
    destinationFolderId: string;
    newName?: string;
  }): Promise<{ monitorUrl: string }> {
    let path = this.buildItemPath(opts.driveId, opts.itemId, opts.itemPath, '/copy');

    let body: Record<string, any> = {
      parentReference: {
        id: opts.destinationFolderId
      }
    };
    if (opts.destinationDriveId) {
      body.parentReference.driveId = opts.destinationDriveId;
    }
    if (opts.newName) {
      body.name = opts.newName;
    }

    let response = await this.api.post(path, body);
    return { monitorUrl: response.headers.location || '' };
  }

  async moveItem(opts: {
    driveId?: string;
    itemId: string;
    destinationFolderId?: string;
    destinationDriveId?: string;
    newName?: string;
  }): Promise<DriveItem> {
    let drivePart = opts.driveId ? `/drives/${safeSegment(opts.driveId)}` : '/me/drive';
    let path = `${drivePart}/items/${safeSegment(opts.itemId)}`;

    let body: Record<string, any> = {};
    if (opts.destinationFolderId) {
      body.parentReference = { id: opts.destinationFolderId };
      if (opts.destinationDriveId) {
        body.parentReference.driveId = opts.destinationDriveId;
      }
    }
    if (opts.newName) {
      body.name = opts.newName;
    }

    let response = await this.api.patch(path, body);
    return response.data;
  }

  async deleteItem(opts: {
    driveId?: string;
    itemId?: string;
    itemPath?: string;
  }): Promise<void> {
    let path = this.buildItemPath(opts.driveId, opts.itemId, opts.itemPath);
    await this.api.delete(path);
  }

  // --- Search ---

  async search(opts: {
    driveId?: string;
    query: string;
    top?: number;
    skipToken?: string;
  }): Promise<{ items: DriveItem[]; nextLink?: string }> {
    let drivePart = opts.driveId ? `/drives/${safeSegment(opts.driveId)}` : '/me/drive';
    let path = `${drivePart}/root/search(q='${encodeURIComponent(opts.query.replace(/'/g, "''"))}')`;

    let params: Record<string, string> = {};
    if (opts.top) params.$top = String(opts.top);
    if (opts.skipToken) params.$skiptoken = opts.skipToken;

    let response = await this.api.get(path, { params });
    return {
      items: response.data.value,
      nextLink: response.data['@odata.nextLink']
    };
  }

  // --- Sharing & Permissions ---

  async createSharingLink(opts: {
    driveId?: string;
    itemId?: string;
    itemPath?: string;
    type: 'view' | 'edit' | 'embed';
    scope?: 'anonymous' | 'organization' | 'users';
    expirationDateTime?: string;
    password?: string;
  }): Promise<SharingLink> {
    let path = this.buildItemPath(opts.driveId, opts.itemId, opts.itemPath, '/createLink');

    let body: Record<string, any> = {
      type: opts.type
    };
    if (opts.scope) body.scope = opts.scope;
    if (opts.expirationDateTime) body.expirationDateTime = opts.expirationDateTime;
    if (opts.password) body.password = opts.password;

    let response = await this.api.post(path, body);
    return response.data;
  }

  async listPermissions(opts: {
    driveId?: string;
    itemId?: string;
    itemPath?: string;
  }): Promise<Permission[]> {
    let path = this.buildItemPath(opts.driveId, opts.itemId, opts.itemPath, '/permissions');
    let response = await this.api.get(path);
    return response.data.value;
  }

  async addPermission(opts: {
    driveId?: string;
    itemId?: string;
    itemPath?: string;
    recipients: Array<{ email: string }>;
    roles: string[];
    message?: string;
    requireSignIn?: boolean;
    sendInvitation?: boolean;
  }): Promise<Permission[]> {
    let path = this.buildItemPath(opts.driveId, opts.itemId, opts.itemPath, '/invite');

    let body: Record<string, any> = {
      recipients: recipients(opts.recipients),
      roles: opts.roles,
      requireSignIn: opts.requireSignIn !== false,
      sendInvitation: opts.sendInvitation !== false
    };
    if (opts.message) body.message = opts.message;

    let response = await this.api.post(path, body);
    return response.data.value;
  }

  async removePermission(opts: {
    driveId?: string;
    itemId: string;
    permissionId: string;
  }): Promise<void> {
    let drivePart = opts.driveId ? `/drives/${safeSegment(opts.driveId)}` : '/me/drive';
    let path = `${drivePart}/items/${safeSegment(opts.itemId)}/permissions/${safeSegment(opts.permissionId)}`;
    await this.api.delete(path);
  }

  // --- Delta (Change Tracking) ---

  async getDelta(opts: { driveId: string; deltaLink?: string }): Promise<unknown> {
    let path = opts.deltaLink
      ? validateDriveDeltaLink(opts.deltaLink, opts.driveId)
      : '/me/drive/root/delta';
    let response = await this.api.get(path, {
      headers: { deltaExcludeParent: 'true' },
      params: opts.deltaLink ? undefined : { token: 'latest', $top: 100 }
    });
    return response.data;
  }

  // --- Subscriptions (Webhooks) ---

  async createSubscription(opts: {
    notificationUrl: string;
    resource: string;
    changeType: string;
    expirationDateTime: string;
    clientState?: string;
    includeSecurityWebhooks?: boolean;
  }): Promise<SubscriptionResponse> {
    let headers: Record<string, string> = {};
    if (opts.includeSecurityWebhooks) {
      headers.Prefer = 'includesecuritywebhooks';
    }

    let response = await this.api.post(
      '/subscriptions',
      {
        changeType: opts.changeType,
        notificationUrl: opts.notificationUrl,
        resource: opts.resource,
        expirationDateTime: opts.expirationDateTime,
        clientState: opts.clientState
      },
      { headers }
    );

    return response.data;
  }

  async updateSubscription(
    subscriptionId: string,
    expirationDateTime: string
  ): Promise<SubscriptionResponse> {
    let response = await this.api.patch(`/subscriptions/${safeSegment(subscriptionId)}`, {
      expirationDateTime
    });
    return response.data;
  }

  async deleteSubscription(subscriptionId: string): Promise<void> {
    await this.api.delete(`/subscriptions/${safeSegment(subscriptionId)}`);
  }

  // --- Thumbnails ---

  async getThumbnails(opts: { driveId?: string; itemId?: string; itemPath?: string }): Promise<
    Array<{
      id: string;
      small?: { url: string; width: number; height: number };
      medium?: { url: string; width: number; height: number };
      large?: { url: string; width: number; height: number };
    }>
  > {
    let path = this.buildItemPath(opts.driveId, opts.itemId, opts.itemPath, '/thumbnails');
    let response = await this.api.get(path);
    return response.data.value;
  }

  // --- Preview ---

  async getPreview(opts: {
    driveId?: string;
    itemId?: string;
    itemPath?: string;
  }): Promise<{ getUrl: string; postUrl: string; postParameters: string }> {
    let path = this.buildItemPath(opts.driveId, opts.itemId, opts.itemPath, '/preview');
    let response = await this.api.post(path, {});
    return response.data;
  }

  // --- Helpers ---

  private buildItemPath(
    driveId?: string,
    itemId?: string,
    itemPath?: string,
    suffix: string = ''
  ): string {
    let drivePart = driveId ? `/drives/${safeSegment(driveId)}` : '/me/drive';

    if (itemPath) {
      let normalizedPath = encodeItemPath(itemPath);
      if (!normalizedPath) {
        return `${drivePart}/root${suffix}`;
      }
      if (suffix === '/children') {
        return `${drivePart}/root:${normalizedPath}:/children`;
      }
      if (suffix) {
        return `${drivePart}/root:${normalizedPath}:${suffix}`;
      }
      return `${drivePart}/root:${normalizedPath}`;
    }

    if (itemId) {
      return `${drivePart}/items/${safeSegment(itemId)}${suffix}`;
    }

    return `${drivePart}/root${suffix}`;
  }
}

// Helper function
let recipients = (list: Array<{ email: string }>) =>
  list.map(r => ({ '@odata.type': 'microsoft.graph.driveRecipient', email: r.email }));
