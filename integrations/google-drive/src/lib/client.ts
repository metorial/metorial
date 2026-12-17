import {
  createApiServiceError,
  createAxios,
  decodeApiErrorBody,
  getApiErrorStatus,
  isApiErrorRecord as isRecord,
  readApiErrorText,
  type SlateAxiosErrorOptions
} from 'slates';
import type {
  ChangeListResponse,
  CommentListResponse,
  DriveApp,
  DriveAppListResponse,
  DriveChange,
  DriveComment,
  DriveFile,
  DrivePermission,
  DriveReply,
  DriveRevision,
  FileListResponse,
  PermissionListResponse,
  RevisionListResponse,
  SharedDrive,
  SharedDriveListResponse
} from './types';

let FILE_FIELDS =
  'id,name,mimeType,version,driveId,description,starred,trashed,parents,webViewLink,webContentLink,iconLink,thumbnailLink,size,createdTime,modifiedTime,sharedWithMeTime,owners,lastModifyingUser,shared,capabilities';

export let GOOGLE_DRIVE_DEFAULT_PAGE_SIZE = 100;
export let GOOGLE_DRIVE_MAX_PAGE_SIZE = 1000;
export let GOOGLE_DRIVE_CHANGES_MAX_PAGE_SIZE = 1000;

const GOOGLE_WORKSPACE_MIME_PREFIX = 'application/vnd.google-apps.';
const GOOGLE_VIDS_MIME_TYPE = 'application/vnd.google-apps.vid';
const EXPORTABLE_GOOGLE_WORKSPACE_MIME_TYPES = new Set([
  'application/vnd.google-apps.document',
  'application/vnd.google-apps.spreadsheet',
  'application/vnd.google-apps.presentation',
  'application/vnd.google-apps.drawing',
  'application/vnd.google-apps.script'
]);
const INVALID_PAGE_TOKEN_PLACEHOLDERS = new Set([
  '(no output)',
  'no output',
  'undefined',
  'null'
]);

const TEXT_MIME_BY_EXTENSION: Record<string, string> = {
  csv: 'text/csv',
  html: 'text/html',
  htm: 'text/html',
  json: 'application/json',
  md: 'text/markdown',
  markdown: 'text/markdown',
  txt: 'text/plain',
  xml: 'application/xml'
};

const getFileExtension = (name: string) => {
  let index = name.lastIndexOf('.');
  if (index === -1 || index === name.length - 1) return undefined;
  return name.slice(index + 1).toLowerCase();
};

const inferUploadContentType = (params: {
  name: string;
  mimeType?: string;
  sourceMimeType?: string;
  contentEncoding?: 'base64' | 'text';
}) => {
  if (params.sourceMimeType?.trim()) return params.sourceMimeType.trim();

  if (params.mimeType && !params.mimeType.startsWith(GOOGLE_WORKSPACE_MIME_PREFIX)) {
    return params.mimeType;
  }

  if (params.contentEncoding !== 'base64') {
    let extension = getFileExtension(params.name);
    if (extension && TEXT_MIME_BY_EXTENSION[extension]) {
      return TEXT_MIME_BY_EXTENSION[extension];
    }
    return 'text/plain';
  }

  return 'application/octet-stream';
};

let mapFile = (raw: any): DriveFile => ({
  fileId: raw.id,
  name: raw.name,
  mimeType: raw.mimeType,
  version: raw.version,
  driveId: raw.driveId,
  description: raw.description,
  starred: raw.starred,
  trashed: raw.trashed,
  parents: raw.parents,
  webViewLink: raw.webViewLink,
  webContentLink: raw.webContentLink,
  iconLink: raw.iconLink,
  thumbnailLink: raw.thumbnailLink,
  size: raw.size,
  createdTime: raw.createdTime,
  modifiedTime: raw.modifiedTime,
  sharedWithMeTime: raw.sharedWithMeTime,
  owners: raw.owners?.map((o: any) => ({
    displayName: o.displayName,
    emailAddress: o.emailAddress,
    photoLink: o.photoLink,
    permissionId: o.permissionId
  })),
  lastModifyingUser: raw.lastModifyingUser
    ? {
        displayName: raw.lastModifyingUser.displayName,
        emailAddress: raw.lastModifyingUser.emailAddress,
        photoLink: raw.lastModifyingUser.photoLink,
        permissionId: raw.lastModifyingUser.permissionId
      }
    : undefined,
  shared: raw.shared,
  capabilities: raw.capabilities
});

let mapPermission = (raw: any): DrivePermission => ({
  permissionId: raw.id,
  role: raw.role,
  type: raw.type,
  emailAddress: raw.emailAddress,
  domain: raw.domain,
  displayName: raw.displayName,
  expirationTime: raw.expirationTime,
  allowFileDiscovery: raw.allowFileDiscovery
});

let mapComment = (raw: any): DriveComment => ({
  commentId: raw.id,
  content: raw.content,
  createdTime: raw.createdTime,
  modifiedTime: raw.modifiedTime,
  author: {
    displayName: raw.author?.displayName,
    emailAddress: raw.author?.emailAddress,
    photoLink: raw.author?.photoLink
  },
  resolved: raw.resolved || false,
  replies: raw.replies?.map(mapReply),
  quotedFileContent: raw.quotedFileContent,
  anchor: raw.anchor
});

let mapReply = (raw: any): DriveReply => ({
  replyId: raw.id,
  content: raw.content,
  createdTime: raw.createdTime,
  modifiedTime: raw.modifiedTime,
  author: {
    displayName: raw.author?.displayName,
    emailAddress: raw.author?.emailAddress,
    photoLink: raw.author?.photoLink
  },
  action: raw.action
});

let mapRevision = (raw: any): DriveRevision => ({
  revisionId: raw.id,
  mimeType: raw.mimeType,
  modifiedTime: raw.modifiedTime,
  lastModifyingUser: raw.lastModifyingUser
    ? {
        displayName: raw.lastModifyingUser.displayName,
        emailAddress: raw.lastModifyingUser.emailAddress,
        photoLink: raw.lastModifyingUser.photoLink
      }
    : undefined,
  size: raw.size,
  keepForever: raw.keepForever,
  publishAuto: raw.publishAuto,
  published: raw.published,
  originalFilename: raw.originalFilename
});

let mapSharedDrive = (raw: any): SharedDrive => ({
  driveId: raw.id,
  name: raw.name,
  createdTime: raw.createdTime,
  hidden: raw.hidden,
  capabilities: raw.capabilities,
  restrictions: raw.restrictions
});

let mapDriveApp = (raw: any): DriveApp => ({
  appId: raw.id,
  name: raw.name,
  objectType: raw.objectType || undefined,
  shortDescription: raw.shortDescription || undefined,
  longDescription: raw.longDescription || undefined,
  productId: raw.productId || undefined,
  productUrl: raw.productUrl || undefined,
  installed: raw.installed,
  authorized: raw.authorized,
  useByDefault: raw.useByDefault,
  hasDriveWideScope: raw.hasDriveWideScope,
  supportsCreate: raw.supportsCreate,
  supportsImport: raw.supportsImport,
  supportsMultiOpen: raw.supportsMultiOpen,
  supportsOfflineCreate: raw.supportsOfflineCreate,
  primaryMimeTypes: raw.primaryMimeTypes,
  secondaryMimeTypes: raw.secondaryMimeTypes,
  primaryFileExtensions: raw.primaryFileExtensions,
  secondaryFileExtensions: raw.secondaryFileExtensions,
  openUrlTemplate: raw.openUrlTemplate || undefined,
  createUrl: raw.createUrl || undefined,
  createInFolderTemplate: raw.createInFolderTemplate || undefined,
  icons: raw.icons?.map((icon: any) => ({
    size: icon.size,
    category: icon.category,
    iconUrl: icon.iconUrl
  }))
});

let mapChange = (raw: any): DriveChange => ({
  changeId: raw.changeId || raw.id || '',
  changeType: raw.changeType || raw.type || '',
  type: raw.changeType || raw.type || '',
  time: raw.time,
  removed: raw.removed || false,
  fileId: raw.fileId,
  file: raw.file ? mapFile(raw.file) : undefined,
  driveId: raw.driveId,
  drive: raw.drive ? mapSharedDrive(raw.drive) : undefined
});

type DriveErrorDetail = { reason?: string; location?: string; message?: string };

const MAX_DRIVE_ERROR_DETAILS = 5;

let optionalString = (value: unknown) =>
  readApiErrorText(value, { includeNumbers: false })?.slice(0, 200);

const MAX_DECODED_ERROR_BODY_BYTES = 64 * 1024;
const MAX_TEXT_ERROR_BODY_CHARS = 500;
let decodedErrorBodies = new WeakMap<object, unknown>();

// Export downloads use responseType=arraybuffer, so Drive's JSON error body arrives as bytes.
let decodeDriveErrorBody = (data: unknown): unknown => {
  let bytes = data instanceof ArrayBuffer || ArrayBuffer.isView(data) ? data : undefined;
  if (bytes && decodedErrorBodies.has(bytes)) return decodedErrorBodies.get(bytes);
  if (!bytes && typeof data !== 'string') return data;

  let decoded = decodeApiErrorBody(data, { maxBytes: MAX_DECODED_ERROR_BODY_BYTES });
  if (typeof decoded === 'string') {
    // Prefer the HTTP status text over raw HTML error pages or empty bodies.
    let text = readApiErrorText(decoded);
    decoded = text ? text.slice(0, MAX_TEXT_ERROR_BODY_CHARS) : {};
  }

  if (bytes) decodedErrorBodies.set(bytes, decoded);
  return decoded;
};

let collectDriveErrorDetails = (data: unknown): DriveErrorDetail[] => {
  let errors = isRecord(data) && isRecord(data.error) ? data.error.errors : undefined;
  if (!Array.isArray(errors)) return [];

  let details: DriveErrorDetail[] = [];
  for (let error of errors) {
    if (!isRecord(error)) continue;
    let detail: DriveErrorDetail = {
      reason: optionalString(error.reason),
      location: optionalString(error.location),
      message: optionalString(error.message)
    };
    if (
      details.some(
        existing =>
          existing.reason === detail.reason &&
          existing.location === detail.location &&
          existing.message === detail.message
      )
    ) {
      continue;
    }
    details.push(detail);
    if (details.length >= MAX_DRIVE_ERROR_DETAILS) break;
  }
  return details;
};

// createAxios rejects with SlateError (no `.response`), and its sanitized response
// baggage truncates Drive's nested `error.errors[]` fields, so keep a flat copy.
let driveErrorMapping: SlateAxiosErrorOptions = {
  extractResponseData: response => decodeDriveErrorBody(response.data),
  mapAxiosError: error => {
    let driveErrors = collectDriveErrorDetails(decodeDriveErrorBody(error.response?.data));
    return driveErrors.length > 0 ? { baggage: { driveErrors } } : undefined;
  }
};

function httpStatusFromAxiosError(e: unknown): number | undefined {
  let status = getApiErrorStatus(e);
  return typeof status === 'number' ? status : undefined;
}

function driveErrorDetailsFromError(e: unknown): DriveErrorDetail[] {
  if (!isRecord(e)) return [];
  if (isRecord(e.response)) {
    return collectDriveErrorDetails(decodeDriveErrorBody(e.response.data));
  }
  let baggage = isRecord(e.data) && isRecord(e.data.baggage) ? e.data.baggage : undefined;
  return Array.isArray(baggage?.driveErrors)
    ? (baggage.driveErrors as DriveErrorDetail[])
    : [];
}

function isInvalidDriveQueryError(e: unknown): boolean {
  return (
    httpStatusFromAxiosError(e) === 400 &&
    driveErrorDetailsFromError(e).some(error => error.location === 'q')
  );
}

export function normalizeGoogleDrivePageToken(pageToken?: string): string | undefined {
  if (pageToken === undefined) return undefined;

  let trimmed = pageToken.trim();
  if (!trimmed) return undefined;

  if (INVALID_PAGE_TOKEN_PLACEHOLDERS.has(trimmed.toLowerCase())) {
    throw createApiServiceError(
      `Invalid pageToken "${trimmed}". Omit pageToken unless it is exactly the nextPageToken returned by a previous Google Drive response.`,
      { reason: 'invalid_page_token' }
    );
  }

  return trimmed;
}

export function normalizeGoogleDrivePageSize(pageSize?: number): number {
  if (pageSize === undefined) return GOOGLE_DRIVE_DEFAULT_PAGE_SIZE;

  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > GOOGLE_DRIVE_MAX_PAGE_SIZE) {
    throw createApiServiceError(
      `pageSize must be an integer between 1 and ${GOOGLE_DRIVE_MAX_PAGE_SIZE}.`,
      { reason: 'invalid_page_size' }
    );
  }

  return pageSize;
}

export function normalizeGoogleDriveChangesPageSize(pageSize?: number): number {
  if (pageSize === undefined) return GOOGLE_DRIVE_DEFAULT_PAGE_SIZE;

  if (
    !Number.isInteger(pageSize) ||
    pageSize < 1 ||
    pageSize > GOOGLE_DRIVE_CHANGES_MAX_PAGE_SIZE
  ) {
    throw createApiServiceError(
      `pageSize must be an integer between 1 and ${GOOGLE_DRIVE_CHANGES_MAX_PAGE_SIZE} for Drive changes.`,
      { reason: 'invalid_changes_page_size' }
    );
  }

  return pageSize;
}

/** Replace generic axios 404 with something actionable (wrong id, wrong account, no access). */
function driveFileNotFoundError(fileId: string, parent?: unknown) {
  return createApiServiceError(
    `Drive returned 404 for file id "${fileId}". ` +
      `Google does not expose that id to the signed-in Google account (wrong id, deleted/trashed file, or different account than in the browser). ` +
      `Copy the id from the open tab URL (/file/d/..., /document/d/..., etc.), confirm the connected Google account is the same user that can open the file, ` +
      `and check for typos (I vs l, O vs 0).`,
    {
      reason: 'drive_file_not_found',
      upstreamStatus: 404,
      parent
    }
  );
}

export class GoogleDriveClient {
  private api;
  private uploadApi;

  constructor(token: string) {
    this.api = createAxios({
      baseURL: 'https://www.googleapis.com/drive/v3',
      headers: {
        Authorization: `Bearer ${token}`
      },
      errorMapping: driveErrorMapping
    });

    this.uploadApi = createAxios({
      baseURL: 'https://www.googleapis.com/upload/drive/v3',
      headers: {
        Authorization: `Bearer ${token}`
      },
      errorMapping: driveErrorMapping
    });
  }

  // ---- Files ----

  async getFile(fileId: string): Promise<DriveFile> {
    let response = await this.api.get(`/files/${encodeURIComponent(fileId)}`, {
      params: { fields: FILE_FIELDS, supportsAllDrives: true }
    });
    return mapFile(response.data);
  }

  /** Minimal metadata for download/export guards (one cheap GET). */
  async getFileLightMeta(
    fileId: string
  ): Promise<{ mimeType?: string; size?: string; name?: string }> {
    try {
      let response = await this.api.get(`/files/${encodeURIComponent(fileId)}`, {
        params: { fields: 'mimeType,size,name', supportsAllDrives: true }
      });
      return {
        mimeType: response.data.mimeType,
        size: response.data.size,
        name: response.data.name
      };
    } catch (e) {
      if (httpStatusFromAxiosError(e) === 404) {
        throw driveFileNotFoundError(fileId, e);
      }
      throw e;
    }
  }

  async listFiles(params: {
    query?: string;
    pageSize?: number;
    pageToken?: string;
    orderBy?: string;
    driveId?: string;
    spaces?: string;
  }): Promise<FileListResponse> {
    let pageToken = normalizeGoogleDrivePageToken(params.pageToken);
    let requestParams: Record<string, any> = {
      fields: `nextPageToken,incompleteSearch,files(${FILE_FIELDS})`,
      pageSize: normalizeGoogleDrivePageSize(params.pageSize),
      supportsAllDrives: true,
      includeItemsFromAllDrives: true
    };

    if (params.query) requestParams.q = params.query;
    if (pageToken) requestParams.pageToken = pageToken;
    if (params.orderBy) requestParams.orderBy = params.orderBy;
    if (params.driveId) {
      requestParams.driveId = params.driveId;
      requestParams.corpora = 'drive';
    }
    if (params.spaces) requestParams.spaces = params.spaces;

    let response: any;
    try {
      response = await this.api.get('/files', { params: requestParams });
    } catch (e) {
      if (params.query && isInvalidDriveQueryError(e)) {
        throw createApiServiceError(
          "Google Drive rejected the search query. Use Drive query syntax in the form `query_term operator value`; wrap string values in single quotes and escape apostrophes or backslashes with a backslash. For example: `name contains 'report' and trashed = false`. To search by keywords, use `fullText contains 'keyword'` or `name contains 'keyword'` instead of plain text.",
          {
            reason: 'invalid_search_query',
            upstreamStatus: 400,
            parent: e
          }
        );
      }
      let driveErrors = driveErrorDetailsFromError(e);
      let isPageTokenError =
        driveErrors.some(error => error.location === 'pageToken') || driveErrors.length === 0;
      if (pageToken && httpStatusFromAxiosError(e) === 400 && isPageTokenError) {
        throw createApiServiceError(
          'Google Drive rejected pageToken. Discard the token and restart pagination by omitting pageToken; only reuse the exact nextPageToken from a previous response with the same query, orderBy, driveId, and spaces.',
          {
            reason: 'invalid_page_token',
            upstreamStatus: 400,
            parent: e
          }
        );
      }
      throw e;
    }

    return {
      files: (response.data.files || []).map(mapFile),
      nextPageToken: response.data.nextPageToken,
      incompleteSearch: response.data.incompleteSearch
    };
  }

  async createFile(params: {
    name: string;
    mimeType?: string;
    parents?: string[];
    description?: string;
    starred?: boolean;
  }): Promise<DriveFile> {
    let response = await this.api.post(
      '/files',
      {
        name: params.name,
        mimeType: params.mimeType,
        parents: params.parents,
        description: params.description,
        starred: params.starred
      },
      {
        params: { fields: FILE_FIELDS, supportsAllDrives: true }
      }
    );
    return mapFile(response.data);
  }

  async uploadFile(params: {
    name: string;
    mimeType?: string;
    parents?: string[];
    description?: string;
    content: string;
    contentEncoding?: 'base64' | 'text';
    sourceMimeType?: string;
    convertToGoogleFormat?: string;
  }): Promise<DriveFile> {
    let metadata: Record<string, any> = { name: params.name };
    if (params.parents) metadata.parents = params.parents;
    if (params.description) metadata.description = params.description;
    if (params.mimeType) metadata.mimeType = params.mimeType;

    let boundary = `-------slate_boundary_${Date.now()}`;
    let contentType = inferUploadContentType(params);

    let fileContent: string;
    if (params.contentEncoding === 'base64') {
      try {
        fileContent = atob(params.content);
      } catch {
        throw createApiServiceError('Provide valid base64 file content or use text encoding.');
      }
    } else {
      fileContent = params.content;
    }

    let uploadParams: Record<string, any> = {
      uploadType: 'multipart',
      fields: FILE_FIELDS,
      supportsAllDrives: true
    };

    let body = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n--${boundary}\r\nContent-Type: ${contentType}\r\n\r\n${fileContent}\r\n--${boundary}--`;

    let response = await this.uploadApi.post('files', body, {
      params: uploadParams,
      headers: {
        'Content-Type': `multipart/related; boundary=${boundary}`
      }
    });
    return mapFile(response.data);
  }

  async updateFile(
    fileId: string,
    params: {
      name?: string;
      mimeType?: string;
      description?: string;
      starred?: boolean;
      trashed?: boolean;
      addParents?: string[];
      removeParents?: string[];
    }
  ): Promise<DriveFile> {
    let body: Record<string, any> = {};
    if (params.name !== undefined) body.name = params.name;
    if (params.mimeType !== undefined) body.mimeType = params.mimeType;
    if (params.description !== undefined) body.description = params.description;
    if (params.starred !== undefined) body.starred = params.starred;
    if (params.trashed !== undefined) body.trashed = params.trashed;

    let requestParams: Record<string, any> = {
      fields: FILE_FIELDS,
      supportsAllDrives: true
    };
    if (params.addParents?.length) requestParams.addParents = params.addParents.join(',');
    if (params.removeParents?.length)
      requestParams.removeParents = params.removeParents.join(',');

    let response = await this.api.patch(`/files/${encodeURIComponent(fileId)}`, body, {
      params: requestParams
    });
    return mapFile(response.data);
  }

  async copyFile(
    fileId: string,
    params: {
      name?: string;
      parents?: string[];
      description?: string;
    }
  ): Promise<DriveFile> {
    let body: Record<string, any> = {};
    if (params.name) body.name = params.name;
    if (params.parents) body.parents = params.parents;
    if (params.description) body.description = params.description;

    let response = await this.api.post(`/files/${encodeURIComponent(fileId)}/copy`, body, {
      params: { fields: FILE_FIELDS, supportsAllDrives: true }
    });
    return mapFile(response.data);
  }

  async deleteFile(fileId: string): Promise<void> {
    await this.api.delete(`/files/${encodeURIComponent(fileId)}`, {
      params: { supportsAllDrives: true }
    });
  }

  async emptyTrash(): Promise<void> {
    await this.api.delete('/files/trash');
  }

  async exportFile(
    fileId: string,
    exportMimeType: string
  ): Promise<{ content: Buffer; mimeType?: string; byteLength: number }> {
    let meta = await this.getFileLightMeta(fileId);
    if (!meta.mimeType || !EXPORTABLE_GOOGLE_WORKSPACE_MIME_TYPES.has(meta.mimeType)) {
      let guidance =
        meta.mimeType === GOOGLE_VIDS_MIME_TYPE
          ? 'Google Vids cannot be exported, and downloading Google Vids is not currently supported by this integration. Use the Google Drive `files.download` API outside this integration.'
          : meta.mimeType?.startsWith(GOOGLE_WORKSPACE_MIME_PREFIX)
            ? 'Drive does not provide an export format for this type of Google Workspace item.'
            : 'Drive only exports Google Workspace files. Use the **Get Download URL** tool instead.';
      throw createApiServiceError(
        `This file cannot be exported (${meta.mimeType ?? 'unknown MIME type'}${meta.name ? `, "${meta.name}"` : ''}). ${guidance}`,
        { reason: 'google_drive_file_not_exportable' }
      );
    }

    let response: any;
    try {
      response = await this.api.get(`/files/${encodeURIComponent(fileId)}/export`, {
        params: { mimeType: exportMimeType },
        responseType: 'arraybuffer'
      });
    } catch (e) {
      if (httpStatusFromAxiosError(e) === 404) {
        throw driveFileNotFoundError(fileId, e);
      }
      throw e;
    }
    let buf = Buffer.from(response.data as ArrayBuffer);
    let ct = response.headers['content-type'];
    let mimeType = Array.isArray(ct) ? ct[0] : ct;
    return {
      content: buf,
      mimeType: typeof mimeType === 'string' ? mimeType : undefined,
      byteLength: buf.length
    };
  }

  async getFileDownloadLink(fileId: string): Promise<{
    fileId: string;
    downloadUrl: string;
    fileName: string;
    mimeType?: string;
    byteLength?: number;
  }> {
    let response: any;
    try {
      response = await this.api.get(`/files/${encodeURIComponent(fileId)}`, {
        params: {
          fields: 'id,name,mimeType,size,webContentLink,capabilities(canDownload)',
          supportsAllDrives: true
        }
      });
    } catch (e) {
      if (httpStatusFromAxiosError(e) === 404) {
        throw driveFileNotFoundError(fileId, e);
      }
      throw e;
    }

    let file = mapFile(response.data);
    if (file.mimeType?.startsWith(GOOGLE_WORKSPACE_MIME_PREFIX)) {
      throw createApiServiceError(
        `This file is Google Workspace format (${file.mimeType}${file.name ? `, "${file.name}"` : ''}). ` +
          `Drive does not provide a browser content link for Docs/Sheets/Slides/etc. Use the **Export File** tool instead ` +
          `(e.g. \`text/plain\`, \`application/pdf\`, or DOCX/XLSX depending on the source type).`,
        { reason: 'google_workspace_download_requires_export' }
      );
    }

    if (file.capabilities?.canDownload === false) {
      throw createApiServiceError(
        `Google Drive does not allow the signed-in user to download "${file.name}". The owner may have restricted downloads, or the user may not have sufficient access.`,
        { reason: 'google_drive_download_restricted' }
      );
    }

    if (!file.webContentLink) {
      throw createApiServiceError(
        `Google Drive did not return a browser download link for "${file.name}". Confirm that it is a regular file and that the signed-in user can download it.`,
        { reason: 'google_drive_download_link_unavailable' }
      );
    }

    let byteLength = file.size ? Number(file.size) : Number.NaN;
    return {
      fileId: file.fileId,
      downloadUrl: file.webContentLink,
      fileName: file.name,
      mimeType: file.mimeType,
      byteLength: Number.isFinite(byteLength) ? byteLength : undefined
    };
  }

  async generateFileIds(count: number = 1, space?: string): Promise<string[]> {
    let response = await this.api.get('/files/generateIds', {
      params: { count, space }
    });
    return response.data.ids;
  }

  // ---- Permissions ----

  async listPermissions(
    fileId: string,
    params?: {
      pageSize?: number;
      pageToken?: string;
    }
  ): Promise<PermissionListResponse> {
    let response = await this.api.get(`/files/${encodeURIComponent(fileId)}/permissions`, {
      params: {
        fields:
          'nextPageToken,permissions(id,role,type,emailAddress,domain,displayName,expirationTime,allowFileDiscovery)',
        pageSize: params?.pageSize || 100,
        pageToken: params?.pageToken,
        supportsAllDrives: true
      }
    });
    return {
      permissions: (response.data.permissions || []).map(mapPermission),
      nextPageToken: response.data.nextPageToken
    };
  }

  async createPermission(
    fileId: string,
    params: {
      role: string;
      type: string;
      emailAddress?: string;
      domain?: string;
      allowFileDiscovery?: boolean;
      sendNotificationEmail?: boolean;
      emailMessage?: string;
      transferOwnership?: boolean;
      moveToNewOwnersRoot?: boolean;
    }
  ): Promise<DrivePermission> {
    let body: Record<string, any> = {
      role: params.role,
      type: params.type
    };
    if (params.emailAddress) body.emailAddress = params.emailAddress;
    if (params.domain) body.domain = params.domain;
    if (params.allowFileDiscovery !== undefined)
      body.allowFileDiscovery = params.allowFileDiscovery;

    let queryParams: Record<string, any> = {
      fields: 'id,role,type,emailAddress,domain,displayName,expirationTime,allowFileDiscovery',
      supportsAllDrives: true
    };
    if (params.sendNotificationEmail !== undefined)
      queryParams.sendNotificationEmail = params.sendNotificationEmail;
    if (params.emailMessage) queryParams.emailMessage = params.emailMessage;
    if (params.transferOwnership !== undefined)
      queryParams.transferOwnership = params.transferOwnership;
    if (params.moveToNewOwnersRoot !== undefined)
      queryParams.moveToNewOwnersRoot = params.moveToNewOwnersRoot;

    let response = await this.api.post(
      `/files/${encodeURIComponent(fileId)}/permissions`,
      body,
      {
        params: queryParams
      }
    );
    return mapPermission(response.data);
  }

  async updatePermission(
    fileId: string,
    permissionId: string,
    params: {
      role: string;
      transferOwnership?: boolean;
    }
  ): Promise<DrivePermission> {
    let queryParams: Record<string, any> = {
      fields: 'id,role,type,emailAddress,domain,displayName,expirationTime,allowFileDiscovery',
      supportsAllDrives: true
    };
    if (params.transferOwnership !== undefined)
      queryParams.transferOwnership = params.transferOwnership;

    let response = await this.api.patch(
      `/files/${encodeURIComponent(fileId)}/permissions/${encodeURIComponent(permissionId)}`,
      { role: params.role },
      { params: queryParams }
    );
    return mapPermission(response.data);
  }

  async deletePermission(fileId: string, permissionId: string): Promise<void> {
    await this.api.delete(
      `/files/${encodeURIComponent(fileId)}/permissions/${encodeURIComponent(permissionId)}`,
      { params: { supportsAllDrives: true } }
    );
  }

  // ---- Comments ----

  async listComments(
    fileId: string,
    params?: {
      pageSize?: number;
      pageToken?: string;
      includeDeleted?: boolean;
    }
  ): Promise<CommentListResponse> {
    let response = await this.api.get(`/files/${encodeURIComponent(fileId)}/comments`, {
      params: {
        fields:
          'nextPageToken,comments(id,content,createdTime,modifiedTime,author,resolved,replies,quotedFileContent,anchor)',
        pageSize: params?.pageSize || 100,
        pageToken: params?.pageToken,
        includeDeleted: params?.includeDeleted
      }
    });
    return {
      comments: (response.data.comments || []).map(mapComment),
      nextPageToken: response.data.nextPageToken
    };
  }

  async createComment(
    fileId: string,
    params: {
      content: string;
      anchor?: string;
      quotedFileContent?: { mimeType: string; value: string };
    }
  ): Promise<DriveComment> {
    let response = await this.api.post(
      `/files/${encodeURIComponent(fileId)}/comments`,
      {
        content: params.content,
        anchor: params.anchor,
        quotedFileContent: params.quotedFileContent
      },
      {
        params: {
          fields:
            'id,content,createdTime,modifiedTime,author,resolved,replies,quotedFileContent,anchor'
        }
      }
    );
    return mapComment(response.data);
  }

  async updateComment(
    fileId: string,
    commentId: string,
    content: string
  ): Promise<DriveComment> {
    let response = await this.api.patch(
      `/files/${encodeURIComponent(fileId)}/comments/${encodeURIComponent(commentId)}`,
      { content },
      {
        params: {
          fields:
            'id,content,createdTime,modifiedTime,author,resolved,replies,quotedFileContent,anchor'
        }
      }
    );
    return mapComment(response.data);
  }

  async deleteComment(fileId: string, commentId: string): Promise<void> {
    await this.api.delete(
      `/files/${encodeURIComponent(fileId)}/comments/${encodeURIComponent(commentId)}`
    );
  }

  async createReply(
    fileId: string,
    commentId: string,
    params: {
      content: string;
      action?: string;
    }
  ): Promise<DriveReply> {
    let response = await this.api.post(
      `/files/${encodeURIComponent(fileId)}/comments/${encodeURIComponent(commentId)}/replies`,
      { content: params.content, action: params.action },
      { params: { fields: 'id,content,createdTime,modifiedTime,author,action' } }
    );
    return mapReply(response.data);
  }

  async updateReply(
    fileId: string,
    commentId: string,
    replyId: string,
    content: string
  ): Promise<DriveReply> {
    let response = await this.api.patch(
      `/files/${encodeURIComponent(fileId)}/comments/${encodeURIComponent(commentId)}/replies/${encodeURIComponent(replyId)}`,
      { content },
      { params: { fields: 'id,content,createdTime,modifiedTime,author,action' } }
    );
    return mapReply(response.data);
  }

  async deleteReply(fileId: string, commentId: string, replyId: string): Promise<void> {
    await this.api.delete(
      `/files/${encodeURIComponent(fileId)}/comments/${encodeURIComponent(commentId)}/replies/${encodeURIComponent(replyId)}`
    );
  }

  // ---- Revisions ----

  async listRevisions(
    fileId: string,
    params?: {
      pageSize?: number;
      pageToken?: string;
    }
  ): Promise<RevisionListResponse> {
    let response = await this.api.get(`/files/${encodeURIComponent(fileId)}/revisions`, {
      params: {
        fields:
          'nextPageToken,revisions(id,mimeType,modifiedTime,lastModifyingUser,size,keepForever,publishAuto,published,originalFilename)',
        pageSize: params?.pageSize || 100,
        pageToken: params?.pageToken
      }
    });
    return {
      revisions: (response.data.revisions || []).map(mapRevision),
      nextPageToken: response.data.nextPageToken
    };
  }

  async getRevision(fileId: string, revisionId: string): Promise<DriveRevision> {
    let response = await this.api.get(
      `/files/${encodeURIComponent(fileId)}/revisions/${encodeURIComponent(revisionId)}`,
      {
        params: {
          fields:
            'id,mimeType,modifiedTime,lastModifyingUser,size,keepForever,publishAuto,published,originalFilename'
        }
      }
    );
    return mapRevision(response.data);
  }

  async updateRevision(
    fileId: string,
    revisionId: string,
    params: {
      keepForever?: boolean;
      publishAuto?: boolean;
      published?: boolean;
    }
  ): Promise<DriveRevision> {
    let response = await this.api.patch(
      `/files/${encodeURIComponent(fileId)}/revisions/${encodeURIComponent(revisionId)}`,
      params,
      {
        params: {
          fields:
            'id,mimeType,modifiedTime,lastModifyingUser,size,keepForever,publishAuto,published,originalFilename'
        }
      }
    );
    return mapRevision(response.data);
  }

  async deleteRevision(fileId: string, revisionId: string): Promise<void> {
    await this.api.delete(
      `/files/${encodeURIComponent(fileId)}/revisions/${encodeURIComponent(revisionId)}`
    );
  }

  // ---- Shared Drives ----

  async listSharedDrives(params?: {
    pageSize?: number;
    pageToken?: string;
    query?: string;
  }): Promise<SharedDriveListResponse> {
    let response = await this.api.get('/drives', {
      params: {
        fields: 'nextPageToken,drives(id,name,createdTime,hidden,capabilities,restrictions)',
        pageSize: params?.pageSize || 100,
        pageToken: params?.pageToken,
        q: params?.query
      }
    });
    return {
      drives: (response.data.drives || []).map(mapSharedDrive),
      nextPageToken: response.data.nextPageToken
    };
  }

  async getSharedDrive(driveId: string): Promise<SharedDrive> {
    let response = await this.api.get(`/drives/${encodeURIComponent(driveId)}`, {
      params: { fields: 'id,name,createdTime,hidden,capabilities,restrictions' }
    });
    return mapSharedDrive(response.data);
  }

  async createSharedDrive(name: string, requestId: string): Promise<SharedDrive> {
    let response = await this.api.post(
      '/drives',
      { name },
      {
        params: {
          requestId,
          fields: 'id,name,createdTime,hidden,capabilities,restrictions'
        }
      }
    );
    return mapSharedDrive(response.data);
  }

  async updateSharedDrive(
    driveId: string,
    params: {
      name?: string;
      restrictions?: Record<string, boolean>;
    }
  ): Promise<SharedDrive> {
    let response = await this.api.patch(`/drives/${encodeURIComponent(driveId)}`, params, {
      params: { fields: 'id,name,createdTime,hidden,capabilities,restrictions' }
    });
    return mapSharedDrive(response.data);
  }

  async deleteSharedDrive(driveId: string): Promise<void> {
    await this.api.delete(`/drives/${encodeURIComponent(driveId)}`);
  }

  // ---- Changes ----

  async getStartPageToken(driveId?: string): Promise<string> {
    let params: Record<string, any> = { supportsAllDrives: true };
    if (driveId) {
      params.driveId = driveId;
    }
    let response = await this.api.get('/changes/startPageToken', { params });
    return response.data.startPageToken;
  }

  async listChanges(
    pageToken: string,
    params?: {
      pageSize?: number;
      driveId?: string;
      includeRemoved?: boolean;
      includeCorpusRemovals?: boolean;
      spaces?: string;
    }
  ): Promise<ChangeListResponse> {
    let normalizedPageToken = normalizeGoogleDrivePageToken(pageToken);
    if (!normalizedPageToken) {
      throw createApiServiceError(
        'pageToken is required to list Drive changes. Call getStartPageToken first.',
        { reason: 'missing_changes_page_token' }
      );
    }

    let requestParams: Record<string, any> = {
      pageToken: normalizedPageToken,
      fields: `nextPageToken,newStartPageToken,changes(changeType,time,removed,fileId,file(${FILE_FIELDS}),driveId,drive(id,name,createdTime,hidden))`,
      pageSize: normalizeGoogleDriveChangesPageSize(params?.pageSize),
      supportsAllDrives: true,
      includeItemsFromAllDrives: true
    };
    if (params?.driveId) requestParams.driveId = params.driveId;
    if (params?.includeRemoved !== undefined)
      requestParams.includeRemoved = params.includeRemoved;
    if (params?.includeCorpusRemovals !== undefined)
      requestParams.includeCorpusRemovals = params.includeCorpusRemovals;
    if (params?.spaces) requestParams.spaces = params.spaces;

    let response = await this.api.get('/changes', { params: requestParams });
    return {
      changes: (response.data.changes || []).map(mapChange),
      nextPageToken: response.data.nextPageToken,
      newStartPageToken: response.data.newStartPageToken
    };
  }

  // ---- Watch (Push Notifications) ----

  async watchChanges(
    pageToken: string,
    webhookUrl: string,
    channelId: string,
    params?: {
      expiration?: string;
      driveId?: string;
      token?: string;
    }
  ): Promise<{
    channelId: string;
    resourceId: string;
    expiration: string;
    token?: string;
  }> {
    let body: Record<string, any> = {
      id: channelId,
      type: 'web_hook',
      address: webhookUrl
    };
    if (params?.expiration) body.expiration = params.expiration;
    if (params?.token) body.token = params.token;

    let requestParams: Record<string, any> = {
      pageToken,
      supportsAllDrives: true,
      includeItemsFromAllDrives: true
    };
    if (params?.driveId) requestParams.driveId = params.driveId;

    let response = await this.api.post('/changes/watch', body, { params: requestParams });
    return {
      channelId: response.data.id,
      resourceId: response.data.resourceId,
      expiration: response.data.expiration,
      token: response.data.token
    };
  }

  async stopChannel(channelId: string, resourceId: string): Promise<void> {
    await this.api.post('/channels/stop', {
      id: channelId,
      resourceId
    });
  }

  // ---- About ----

  async getAbout(): Promise<{
    userId?: string;
    displayName?: string;
    emailAddress?: string;
    storageQuotaLimit?: string;
    storageQuotaUsage?: string;
  }> {
    let response = await this.api.get('/about', {
      params: { fields: 'user,storageQuota' }
    });
    return {
      userId: response.data.user?.permissionId,
      displayName: response.data.user?.displayName,
      emailAddress: response.data.user?.emailAddress,
      storageQuotaLimit: response.data.storageQuota?.limit,
      storageQuotaUsage: response.data.storageQuota?.usage
    };
  }

  // ---- Apps ----

  async listApps(params: {
    appFilterExtensions?: string[];
    appFilterMimeTypes?: string[];
    languageCode?: string;
  }): Promise<DriveAppListResponse> {
    let requestParams: Record<string, string> = {};
    if (params.appFilterExtensions?.length) {
      requestParams.appFilterExtensions = params.appFilterExtensions.join(',');
    }
    if (params.appFilterMimeTypes?.length) {
      requestParams.appFilterMimeTypes = params.appFilterMimeTypes.join(',');
    }
    if (params.languageCode) requestParams.languageCode = params.languageCode;

    let response = await this.api.get('/apps', { params: requestParams });
    return {
      apps: (response.data.items || []).map(mapDriveApp),
      defaultAppIds: response.data.defaultAppIds || []
    };
  }

  async getApp(appId: string): Promise<DriveApp> {
    let response = await this.api.get(`/apps/${encodeURIComponent(appId)}`);
    return mapDriveApp(response.data);
  }
}
