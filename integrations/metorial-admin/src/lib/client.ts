import { Buffer } from 'node:buffer';
import { DEFAULT_API_VERSION, getMetorialApiUrl } from '../config';
import {
  encodeMetorialPathParam,
  type MetorialIntrospectionDocs,
  type MetorialMethod
} from './endpoints';
import {
  metorialApiError,
  metorialHttpError,
  metorialServiceError,
  metorialUnsupportedContentTypeError
} from './errors';

type QueryValue = unknown;

type RequestOptions = {
  method?: MetorialMethod;
  token?: string;
  instanceId?: string;
  query?: Record<string, QueryValue>;
  body?: unknown;
  operation: string;
};

export type MetorialEndpointResponse =
  | {
      kind: 'empty';
      status: number;
      statusText: string;
      contentType?: string;
      size: number;
    }
  | {
      kind: 'json';
      status: number;
      statusText: string;
      contentType?: string;
      size: number;
      data: unknown;
    }
  | {
      kind: 'text';
      status: number;
      statusText: string;
      contentType?: string;
      size: number;
      text: string;
    }
  | {
      kind: 'binary';
      status: number;
      statusText: string;
      contentType?: string;
      size: number;
      bytes: Buffer;
    };

let appendQueryValue = (params: URLSearchParams, key: string, value: QueryValue) => {
  if (value === undefined || value === null) return;

  if (Array.isArray(value)) {
    for (let item of value) appendQueryValue(params, key, item);
    return;
  }

  if (typeof value === 'object') {
    for (let [childKey, childValue] of Object.entries(value)) {
      appendQueryValue(params, `${key}[${childKey}]`, childValue);
    }
    return;
  }

  params.append(key, String(value));
};

export type MetorialFileUpload = {
  token: string;
  instanceId?: string;
  purpose: string;
  title?: string;
  filename: string;
  contentType: string;
  bytes: Buffer;
};

let isJsonContentType = (contentType?: string) =>
  !!contentType && /\bjson\b/i.test(contentType);

let isTextContentType = (contentType?: string) =>
  !!contentType &&
  (contentType.startsWith('text/') ||
    /\b(xml|csv|yaml|toml|markdown|html|javascript)\b/i.test(contentType));

let readResponseBuffer = async (response: Response) =>
  Buffer.from(await response.arrayBuffer());

export class MetorialClient {
  private readonly apiUrl: string;
  private readonly apiVersion: string;

  constructor({
    apiUrl = getMetorialApiUrl(),
    apiVersion = DEFAULT_API_VERSION
  }: { apiUrl?: string; apiVersion?: string } = {}) {
    this.apiUrl = apiUrl;
    this.apiVersion = apiVersion;
  }

  private buildUrl(path: string, query?: Record<string, QueryValue>) {
    // `new URL(path, apiUrl)` would drop the path of the API URL, such as /v1 on-prem.
    let url = new URL(`${this.apiUrl}${path}`);

    for (let [key, value] of Object.entries(query ?? {})) {
      appendQueryValue(url.searchParams, key, value);
    }

    return url;
  }

  private async request(path: string, options: RequestOptions) {
    let method = options.method?.toUpperCase() ?? 'GET';
    let url = this.buildUrl(path, options.query);
    let headers: Record<string, string> = {
      'Metorial-Version': this.apiVersion
    };

    if (options.token) headers.Authorization = `Bearer ${options.token}`;
    if (options.instanceId) headers['metorial-instance-id'] = options.instanceId;

    let body: string | undefined;
    if (options.body !== undefined && method !== 'GET') {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(options.body);
    }

    let response: Response;
    try {
      response = await fetch(url, {
        method,
        headers,
        body
      });
    } catch (error) {
      throw metorialApiError(error, options.operation);
    }

    return response;
  }

  private async requestJson<T>(path: string, options: RequestOptions) {
    let response = await this.request(path, options);
    let contentType = response.headers.get('content-type') ?? undefined;
    let body: string;
    try {
      body = await response.text();
    } catch (error) {
      throw metorialApiError(error, `${options.operation} response reading`);
    }

    if (!response.ok) {
      throw metorialHttpError({
        operation: options.operation,
        status: response.status,
        statusText: response.statusText,
        body,
        contentType
      });
    }

    if (!isJsonContentType(contentType)) {
      throw metorialUnsupportedContentTypeError(options.operation, contentType);
    }

    try {
      return JSON.parse(body) as T;
    } catch (error) {
      throw metorialApiError(error, `${options.operation} JSON parsing`);
    }
  }

  async introspectEndpoints() {
    return await this.requestJson<MetorialIntrospectionDocs>(
      '/metorial/introspect/endpoints',
      {
        operation: 'endpoint introspection',
        query: { version: this.apiVersion }
      }
    );
  }

  async listInstances(token: string) {
    return await this.requestJson<unknown>('/instances', {
      operation: 'list instances',
      token
    });
  }

  async getTokenContext(token: string) {
    return await this.requestJson<Record<string, unknown>>('/token', {
      operation: 'get authenticated account context',
      token
    });
  }

  async getInstance(token: string, instanceId: string) {
    return await this.requestJson<Record<string, unknown>>(
      `/instances/${encodeMetorialPathParam('instanceId', instanceId)}`,
      {
        operation: 'get instance',
        token
      }
    );
  }

  async uploadFile(input: MetorialFileUpload) {
    let options = {
      method: 'post' as const,
      token: input.token,
      instanceId: input.instanceId
    };

    let upload = await this.requestJson<{
      id?: unknown;
      upload?: { url?: unknown; method?: unknown };
    }>('/files', {
      ...options,
      operation: 'request file upload URL',
      body: {
        mode: 'get_upload_url',
        purpose: input.purpose,
        title: input.title,
        instance_id: input.instanceId,
        file_name: input.filename,
        file_size: input.bytes.byteLength,
        file_type: input.contentType
      }
    });

    if (typeof upload.id !== 'string' || typeof upload.upload?.url !== 'string') {
      throw metorialServiceError('Metorial API did not return a file upload URL.', {
        reason: 'metorial_api_error'
      });
    }

    let response: Response;
    try {
      response = await fetch(upload.upload.url, {
        method: typeof upload.upload.method === 'string' ? upload.upload.method : 'PUT',
        headers: { 'Content-Type': input.contentType },
        body: input.bytes
      });
    } catch (error) {
      throw metorialApiError(error, 'file content upload');
    }
    if (!response.ok) {
      throw metorialHttpError({
        operation: 'file content upload',
        status: response.status,
        statusText: response.statusText,
        body: await response.text().catch(() => undefined),
        contentType: response.headers.get('content-type') ?? undefined
      });
    }

    return await this.requestJson<Record<string, unknown>>('/files', {
      ...options,
      operation: 'complete file upload',
      body: {
        mode: 'complete',
        file_upload_id: upload.id,
        instance_id: input.instanceId
      }
    });
  }

  async callEndpoint(input: {
    method: MetorialMethod;
    path: string;
    token: string;
    instanceId?: string;
    query?: Record<string, unknown>;
    body?: unknown;
  }): Promise<MetorialEndpointResponse> {
    let response = await this.request(input.path, {
      operation: `${input.method.toUpperCase()} ${input.path}`,
      method: input.method,
      token: input.token,
      instanceId: input.instanceId,
      query: input.query,
      body: input.body
    });
    let contentType = response.headers.get('content-type') ?? undefined;
    let buffer: Buffer;
    try {
      buffer = await readResponseBuffer(response);
    } catch (error) {
      throw metorialApiError(
        error,
        `${input.method.toUpperCase()} ${input.path} response reading`
      );
    }

    if (!response.ok) {
      throw metorialHttpError({
        operation: `${input.method.toUpperCase()} ${input.path}`,
        status: response.status,
        statusText: response.statusText,
        body: buffer.toString('utf8'),
        contentType
      });
    }

    let base = {
      status: response.status,
      statusText: response.statusText,
      contentType,
      size: buffer.byteLength
    };

    if (buffer.byteLength === 0 || response.status === 204) {
      return { ...base, kind: 'empty' };
    }

    if (isJsonContentType(contentType)) {
      try {
        return {
          ...base,
          kind: 'json',
          data: JSON.parse(buffer.toString('utf8')) as unknown
        };
      } catch (error) {
        throw metorialApiError(
          error,
          `${input.method.toUpperCase()} ${input.path} JSON parsing`
        );
      }
    }

    if (isTextContentType(contentType)) {
      return {
        ...base,
        kind: 'text',
        text: buffer.toString('utf8')
      };
    }

    return {
      ...base,
      kind: 'binary',
      bytes: buffer
    };
  }
}
