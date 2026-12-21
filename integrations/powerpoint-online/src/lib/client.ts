import { encodeMicrosoftGraphSiteId } from '@slates/oauth-microsoft';
import { createApiServiceError, createAxios } from 'slates';
import type {
  DriveItem,
  DriveItemVersion,
  Permission,
  Subscription,
  ThumbnailSet
} from './types';

let GRAPH_ORIGIN = 'https://graph.microsoft.com';
let GRAPH_BASE_PATH = '/v1.0';

let invalidInput = (message: string, reason: string) =>
  createApiServiceError(message, { reason: `powerpoint_online_${reason}` });

let hasControlChars = (value: string) => {
  for (let i = 0; i < value.length; i++) {
    let code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
};

let isUnsafeSegment = (value: string) =>
  typeof value !== 'string' ||
  value === '' ||
  value === '.' ||
  value === '..' ||
  /[/\\]/.test(value) ||
  hasControlChars(value);

let safeSegment = (value: string) => {
  if (isUnsafeSegment(value)) {
    throw invalidInput('Invalid path segment.', 'invalid_path_segment');
  }
  return encodeURIComponent(value);
};

// Encodes a drive item path segment by segment, preserving "/" separators.
let encodeItemPath = (path: string) => {
  let trimmed = path.replace(/^\/+/, '').replace(/\/+$/, '');
  if (!trimmed) return '';
  let segments = trimmed.split('/');
  if (segments.some(isUnsafeSegment)) {
    throw invalidInput('Invalid item path.', 'invalid_path_segment');
  }
  return segments.map(segment => `/${encodeURIComponent(segment)}`).join('');
};

// Only follow pagination/delta links on Microsoft Graph; returns a path relative to the base URL.
let toRelativeGraphPath = (link: string) => {
  let parsed: URL;
  try {
    parsed = new URL(link, `${GRAPH_ORIGIN}${GRAPH_BASE_PATH}/`);
  } catch {
    throw invalidInput('Microsoft Graph returned an invalid link.', 'invalid_link');
  }
  if (
    parsed.origin !== GRAPH_ORIGIN ||
    parsed.username ||
    parsed.password ||
    parsed.hash ||
    !parsed.pathname.startsWith(`${GRAPH_BASE_PATH}/`)
  ) {
    throw invalidInput(
      'Refusing to follow a link outside of Microsoft Graph.',
      'invalid_link'
    );
  }
  return parsed.pathname.slice(GRAPH_BASE_PATH.length) + parsed.search;
};

export class GraphClient {
  private axios;

  constructor(private token: string) {
    this.axios = createAxios({
      baseURL: 'https://graph.microsoft.com/v1.0',
      allowAbsoluteUrls: false,
      headers: {
        Authorization: `Bearer ${token}`
      }
    });
  }

  // ─── Drive Item Resolution ───────────────────────────────────────

  private buildItemPath(
    itemId?: string,
    itemPath?: string,
    driveId?: string,
    siteId?: string
  ): string {
    let base: string;
    if (siteId) {
      base = `/sites/${encodeMicrosoftGraphSiteId(siteId)}/drive`;
    } else if (driveId) {
      base = `/drives/${safeSegment(driveId)}`;
    } else {
      base = '/me/drive';
    }

    if (itemId) {
      return `${base}/items/${safeSegment(itemId)}`;
    } else if (itemPath) {
      let encodedPath = encodeItemPath(itemPath);
      return encodedPath ? `${base}/root:${encodedPath}:` : `${base}/root`;
    } else {
      return `${base}/root`;
    }
  }

  // ─── File Operations ─────────────────────────────────────────────

  async getItem(params: {
    itemId?: string;
    itemPath?: string;
    driveId?: string;
    siteId?: string;
  }): Promise<DriveItem> {
    let path = this.buildItemPath(
      params.itemId,
      params.itemPath,
      params.driveId,
      params.siteId
    );
    let response = await this.axios.get(path);
    return response.data;
  }

  async listChildren(params: {
    itemId?: string;
    itemPath?: string;
    driveId?: string;
    siteId?: string;
    top?: number;
    skipToken?: string;
  }): Promise<{ items: DriveItem[]; nextLink?: string }> {
    let path = this.buildItemPath(
      params.itemId,
      params.itemPath,
      params.driveId,
      params.siteId
    );
    let queryParams: Record<string, string> = {};
    if (params.top) queryParams.$top = String(params.top);
    if (params.skipToken) queryParams.$skiptoken = params.skipToken;

    let response = await this.axios.get(`${path}/children`, { params: queryParams });
    return {
      items: response.data.value,
      nextLink: response.data['@odata.nextLink']
    };
  }

  async uploadSmallFile(params: {
    fileName: string;
    content: string;
    contentType?: string;
    parentId?: string;
    parentPath?: string;
    driveId?: string;
    siteId?: string;
    conflictBehavior?: 'rename' | 'replace' | 'fail';
  }): Promise<DriveItem> {
    let base: string;
    if (params.siteId) {
      base = `/sites/${encodeMicrosoftGraphSiteId(params.siteId)}/drive`;
    } else if (params.driveId) {
      base = `/drives/${safeSegment(params.driveId)}`;
    } else {
      base = '/me/drive';
    }

    let uploadPath: string;
    if (params.parentId) {
      uploadPath = `${base}/items/${safeSegment(params.parentId)}:/${safeSegment(params.fileName)}:/content`;
    } else if (params.parentPath) {
      let fullPath = `${encodeItemPath(params.parentPath)}/${safeSegment(params.fileName)}`;
      uploadPath = `${base}/root:${fullPath}:/content`;
    } else {
      uploadPath = `${base}/root:/${safeSegment(params.fileName)}:/content`;
    }

    let queryParams: Record<string, string> = {};
    if (params.conflictBehavior) {
      queryParams['@microsoft.graph.conflictBehavior'] = params.conflictBehavior;
    }

    // Decode base64 content to binary
    let binaryString = atob(params.content);
    let bytes = new Uint8Array(binaryString.length);
    for (let i = 0; i < binaryString.length; i++) {
      bytes[i] = binaryString.charCodeAt(i);
    }

    let response = await this.axios.put(uploadPath, bytes, {
      params: queryParams,
      headers: {
        'Content-Type':
          params.contentType ||
          'application/vnd.openxmlformats-officedocument.presentationml.presentation'
      }
    });

    return response.data;
  }

  async createUploadSession(params: {
    fileName: string;
    parentId?: string;
    parentPath?: string;
    driveId?: string;
    siteId?: string;
    conflictBehavior?: 'rename' | 'replace' | 'fail';
    fileSize: number;
  }): Promise<{ uploadUrl: string; expirationDateTime: string }> {
    let base: string;
    if (params.siteId) {
      base = `/sites/${encodeMicrosoftGraphSiteId(params.siteId)}/drive`;
    } else if (params.driveId) {
      base = `/drives/${safeSegment(params.driveId)}`;
    } else {
      base = '/me/drive';
    }

    let uploadPath: string;
    if (params.parentId) {
      uploadPath = `${base}/items/${safeSegment(params.parentId)}:/${safeSegment(params.fileName)}:/createUploadSession`;
    } else if (params.parentPath) {
      let fullPath = `${encodeItemPath(params.parentPath)}/${safeSegment(params.fileName)}`;
      uploadPath = `${base}/root:${fullPath}:/createUploadSession`;
    } else {
      uploadPath = `${base}/root:/${safeSegment(params.fileName)}:/createUploadSession`;
    }

    let body: Record<string, any> = {
      item: {
        '@microsoft.graph.conflictBehavior': params.conflictBehavior || 'rename',
        name: params.fileName
      }
    };

    let response = await this.axios.post(uploadPath, body);
    return {
      uploadUrl: response.data.uploadUrl,
      expirationDateTime: response.data.expirationDateTime
    };
  }

  async getDownloadUrl(params: {
    itemId?: string;
    itemPath?: string;
    driveId?: string;
    siteId?: string;
    format?: string;
  }): Promise<string> {
    let path = this.buildItemPath(
      params.itemId,
      params.itemPath,
      params.driveId,
      params.siteId
    );
    let contentPath = `${path}/content`;
    let queryParams: Record<string, string> = {};
    if (params.format) {
      queryParams.format = params.format;
    }

    let response = await this.axios.get(contentPath, {
      params: queryParams,
      maxRedirects: 0,
      validateStatus: (status: number) => status >= 200 && status < 400
    });

    // Graph API returns a 302 redirect with the download URL
    if (response.status === 302 && response.headers?.location) {
      return response.headers.location;
    }

    // If the response contains @microsoft.graph.downloadUrl
    if (response.data?.['@microsoft.graph.downloadUrl']) {
      return response.data['@microsoft.graph.downloadUrl'];
    }

    // If we get the item directly, it might have the download URL
    let itemResponse = await this.axios.get(path);
    if (itemResponse.data?.['@microsoft.graph.downloadUrl']) {
      return itemResponse.data['@microsoft.graph.downloadUrl'];
    }

    throw new Error('Unable to obtain download URL');
  }

  async deleteItem(params: {
    itemId?: string;
    itemPath?: string;
    driveId?: string;
    siteId?: string;
  }): Promise<void> {
    let path = this.buildItemPath(
      params.itemId,
      params.itemPath,
      params.driveId,
      params.siteId
    );
    await this.axios.delete(path);
  }

  async moveItem(params: {
    itemId?: string;
    itemPath?: string;
    driveId?: string;
    siteId?: string;
    newParentId?: string;
    newParentDriveId?: string;
    newName?: string;
  }): Promise<DriveItem> {
    let path = this.buildItemPath(
      params.itemId,
      params.itemPath,
      params.driveId,
      params.siteId
    );
    let body: Record<string, any> = {};

    if (params.newParentId) {
      let parentRef: Record<string, string> = { id: params.newParentId };
      if (params.newParentDriveId) {
        parentRef.driveId = params.newParentDriveId;
      }
      body.parentReference = parentRef;
    }

    if (params.newName) {
      body.name = params.newName;
    }

    let response = await this.axios.patch(path, body);
    return response.data;
  }

  async copyItem(params: {
    itemId?: string;
    itemPath?: string;
    driveId?: string;
    siteId?: string;
    newParentId?: string;
    newParentDriveId?: string;
    newName?: string;
  }): Promise<string> {
    let path = this.buildItemPath(
      params.itemId,
      params.itemPath,
      params.driveId,
      params.siteId
    );
    let body: Record<string, any> = {};

    if (params.newParentId) {
      let parentRef: Record<string, string> = { id: params.newParentId };
      if (params.newParentDriveId) {
        parentRef.driveId = params.newParentDriveId;
      }
      body.parentReference = parentRef;
    }

    if (params.newName) {
      body.name = params.newName;
    }

    let response = await this.axios.post(`${path}/copy`, body, {
      validateStatus: (status: number) => status >= 200 && status < 400
    });

    // Copy returns a 202 with a monitor URL in the Location header
    return response.headers?.location || '';
  }

  async updateItem(params: {
    itemId?: string;
    itemPath?: string;
    driveId?: string;
    siteId?: string;
    name?: string;
    description?: string;
  }): Promise<DriveItem> {
    let path = this.buildItemPath(
      params.itemId,
      params.itemPath,
      params.driveId,
      params.siteId
    );
    let body: Record<string, any> = {};

    if (params.name !== undefined) body.name = params.name;
    if (params.description !== undefined) body.description = params.description;

    let response = await this.axios.patch(path, body);
    return response.data;
  }

  // ─── Sharing & Permissions ───────────────────────────────────────

  async createSharingLink(params: {
    itemId?: string;
    itemPath?: string;
    driveId?: string;
    siteId?: string;
    linkType: 'view' | 'edit' | 'embed';
    scope?: 'anonymous' | 'organization' | 'users';
    password?: string;
    expirationDateTime?: string;
  }): Promise<Permission> {
    let path = this.buildItemPath(
      params.itemId,
      params.itemPath,
      params.driveId,
      params.siteId
    );
    let body: Record<string, any> = {
      type: params.linkType
    };

    if (params.scope) body.scope = params.scope;
    if (params.password) body.password = params.password;
    if (params.expirationDateTime) body.expirationDateTime = params.expirationDateTime;

    let response = await this.axios.post(`${path}/createLink`, body);
    return response.data;
  }

  async inviteUsers(params: {
    itemId?: string;
    itemPath?: string;
    driveId?: string;
    siteId?: string;
    recipients: { email: string }[];
    roles: string[];
    message?: string;
    requireSignIn?: boolean;
    sendInvitation?: boolean;
  }): Promise<Permission[]> {
    let path = this.buildItemPath(
      params.itemId,
      params.itemPath,
      params.driveId,
      params.siteId
    );
    let body: Record<string, any> = {
      recipients: params.recipients,
      roles: params.roles,
      requireSignIn: params.requireSignIn ?? true,
      sendInvitation: params.sendInvitation ?? true
    };

    if (params.message) body.message = params.message;

    let response = await this.axios.post(`${path}/invite`, body);
    return response.data.value;
  }

  async listPermissions(params: {
    itemId?: string;
    itemPath?: string;
    driveId?: string;
    siteId?: string;
  }): Promise<Permission[]> {
    let path = this.buildItemPath(
      params.itemId,
      params.itemPath,
      params.driveId,
      params.siteId
    );
    let response = await this.axios.get(`${path}/permissions`);
    return response.data.value;
  }

  async deletePermission(params: {
    itemId: string;
    permissionId: string;
    driveId?: string;
    siteId?: string;
  }): Promise<void> {
    let path = this.buildItemPath(params.itemId, undefined, params.driveId, params.siteId);
    await this.axios.delete(`${path}/permissions/${safeSegment(params.permissionId)}`);
  }

  // ─── Versions ────────────────────────────────────────────────────

  async listVersions(params: {
    itemId?: string;
    itemPath?: string;
    driveId?: string;
    siteId?: string;
  }): Promise<DriveItemVersion[]> {
    let path = this.buildItemPath(
      params.itemId,
      params.itemPath,
      params.driveId,
      params.siteId
    );
    let response = await this.axios.get(`${path}/versions`);
    return response.data.value;
  }

  async restoreVersion(params: {
    itemId: string;
    versionId: string;
    driveId?: string;
    siteId?: string;
  }): Promise<void> {
    let path = this.buildItemPath(params.itemId, undefined, params.driveId, params.siteId);
    await this.axios.post(`${path}/versions/${safeSegment(params.versionId)}/restoreVersion`);
  }

  // ─── Thumbnails & Previews ──────────────────────────────────────

  async getThumbnails(params: {
    itemId?: string;
    itemPath?: string;
    driveId?: string;
    siteId?: string;
  }): Promise<ThumbnailSet[]> {
    let path = this.buildItemPath(
      params.itemId,
      params.itemPath,
      params.driveId,
      params.siteId
    );
    let response = await this.axios.get(`${path}/thumbnails`);
    return response.data.value;
  }

  async getPreviewUrl(params: {
    itemId?: string;
    itemPath?: string;
    driveId?: string;
    siteId?: string;
  }): Promise<{ getUrl: string; postUrl: string }> {
    let path = this.buildItemPath(
      params.itemId,
      params.itemPath,
      params.driveId,
      params.siteId
    );
    let response = await this.axios.post(`${path}/preview`, {});
    return {
      getUrl: response.data.getUrl || '',
      postUrl: response.data.postUrl || ''
    };
  }

  // ─── Search ──────────────────────────────────────────────────────

  async searchFiles(params: {
    query: string;
    driveId?: string;
    siteId?: string;
    top?: number;
    skipToken?: string;
  }): Promise<{ items: DriveItem[]; nextLink?: string }> {
    let base: string;
    if (params.siteId) {
      base = `/sites/${encodeMicrosoftGraphSiteId(params.siteId)}/drive`;
    } else if (params.driveId) {
      base = `/drives/${safeSegment(params.driveId)}`;
    } else {
      base = '/me/drive';
    }

    let queryString: Record<string, string> = { q: params.query };
    if (params.top) queryString.$top = String(params.top);
    if (params.skipToken) queryString.$skiptoken = params.skipToken;

    let response = await this.axios.get(
      `${base}/root/search(q='${encodeURIComponent(params.query.replace(/'/g, "''"))}')`,
      {
        params: params.top ? { $top: String(params.top) } : undefined
      }
    );

    return {
      items: response.data.value,
      nextLink: response.data['@odata.nextLink']
    };
  }

  // ─── Subscriptions (Webhooks) ────────────────────────────────────

  async createSubscription(params: {
    resource: string;
    changeType: string;
    notificationUrl: string;
    expirationDateTime: string;
    clientState?: string;
  }): Promise<Subscription> {
    let body: Record<string, any> = {
      changeType: params.changeType,
      notificationUrl: params.notificationUrl,
      resource: params.resource,
      expirationDateTime: params.expirationDateTime
    };

    if (params.clientState) {
      body.clientState = params.clientState;
    }

    let response = await this.axios.post('/subscriptions', body);
    return response.data;
  }

  async deleteSubscription(subscriptionId: string): Promise<void> {
    await this.axios.delete(`/subscriptions/${safeSegment(subscriptionId)}`);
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

  // ─── Delta Queries ───────────────────────────────────────────────

  async getDelta(params: {
    driveId?: string;
    siteId?: string;
    itemId?: string;
    deltaLink?: string;
    token?: string;
  }): Promise<{ items: DriveItem[]; deltaLink?: string; nextLink?: string }> {
    let url: string;

    if (params.deltaLink) {
      // Use the full delta link from a previous response
      let response = await this.axios.get(toRelativeGraphPath(params.deltaLink));
      return {
        items: response.data.value,
        deltaLink: response.data['@odata.deltaLink'],
        nextLink: response.data['@odata.nextLink']
      };
    }

    let base: string;
    if (params.siteId) {
      base = `/sites/${encodeMicrosoftGraphSiteId(params.siteId)}/drive`;
    } else if (params.driveId) {
      base = `/drives/${safeSegment(params.driveId)}`;
    } else {
      base = '/me/drive';
    }

    if (params.itemId) {
      url = `${base}/items/${safeSegment(params.itemId)}/delta`;
    } else {
      url = `${base}/root/delta`;
    }

    let queryParams: Record<string, string> = {};
    if (params.token) {
      queryParams.token = params.token;
    }

    let response = await this.axios.get(url, { params: queryParams });
    return {
      items: response.data.value,
      deltaLink: response.data['@odata.deltaLink'],
      nextLink: response.data['@odata.nextLink']
    };
  }

  // ─── Folder Operations ──────────────────────────────────────────

  async createFolder(params: {
    folderName: string;
    parentId?: string;
    parentPath?: string;
    driveId?: string;
    siteId?: string;
    conflictBehavior?: 'rename' | 'replace' | 'fail';
  }): Promise<DriveItem> {
    let path = this.buildItemPath(
      params.parentId,
      params.parentPath,
      params.driveId,
      params.siteId
    );

    let body: Record<string, any> = {
      name: params.folderName,
      folder: {},
      '@microsoft.graph.conflictBehavior': params.conflictBehavior || 'rename'
    };

    let response = await this.axios.post(`${path}/children`, body);
    return response.data;
  }
}
