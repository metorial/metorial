import { Buffer } from 'node:buffer';
import { createAxios } from 'slates';
import {
  cloudflareWorkersApiError,
  cloudflareWorkersApiResponseError,
  cloudflareWorkersServiceError
} from './errors';

export interface CloudflareAuthConfig {
  token: string;
  email?: string;
  authType: 'api_token' | 'global_api_key';
  accountId: string;
}

export interface WorkerScriptUploadParams {
  scriptName: string;
  scriptContent: string;
  moduleName?: string;
  syntax?: 'module' | 'service_worker';
  contentType?: string;
  compatibilityDate?: string;
  compatibilityFlags?: string[];
  bindings?: Record<string, any>[];
  usageModel?: string;
  logpush?: boolean;
  observability?: {
    enabled?: boolean;
    headSamplingRate?: number;
  };
  placementMode?: string;
  message?: string;
  tag?: string;
  alias?: string;
  bindingsInheritStrict?: boolean;
}

export interface ScriptContentUpdateParams {
  scriptName: string;
  scriptContent: string;
  moduleName?: string;
  syntax?: 'module' | 'service_worker';
  contentType?: string;
}

export interface DownloadedScriptContent {
  content: string;
  contentType: string;
  sizeBytes: number;
}

let isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

let isCloudflareEnvelopeFailure = (value: unknown) =>
  isRecord(value) && value.success === false;

let responseHeader = (headers: unknown, name: string) => {
  if (!headers || typeof headers !== 'object') {
    return undefined;
  }

  let record = headers as Record<string, unknown> & {
    get?: (key: string) => unknown;
  };
  let value = record[name] ?? record[name.toLowerCase()] ?? record.get?.(name);

  return typeof value === 'string' ? value : undefined;
};

let contentTypeWithoutParams = (value: string | undefined, fallback: string) =>
  value?.split(';', 1)[0]?.trim() || fallback;

let toDownloadedContent = (
  data: unknown,
  headers: unknown,
  fallbackContentType: string
): DownloadedScriptContent => {
  let content =
    typeof data === 'string'
      ? data
      : Buffer.isBuffer(data)
        ? data.toString('utf8')
        : isRecord(data)
          ? JSON.stringify(data, null, 2)
          : String(data ?? '');
  let contentType = contentTypeWithoutParams(
    responseHeader(headers, 'content-type'),
    fallbackContentType
  );

  return {
    content,
    contentType,
    sizeBytes: Buffer.byteLength(content, 'utf8')
  };
};

let defaultModuleName = (syntax: 'module' | 'service_worker') =>
  syntax === 'service_worker' ? 'worker.js' : 'index.js';

let defaultContentType = (syntax: 'module' | 'service_worker') =>
  syntax === 'service_worker' ? 'application/javascript' : 'application/javascript+module';

let appendWorkerFile = (
  formData: FormData,
  name: string,
  content: string,
  contentType: string
) => {
  formData.append(name, new Blob([content], { type: contentType }), name);
};

let buildUploadMetadata = (
  params: WorkerScriptUploadParams,
  options: { versionUpload?: boolean } = {}
) => {
  let syntax = options.versionUpload ? 'module' : (params.syntax ?? 'module');
  let moduleName = params.moduleName || defaultModuleName(syntax);
  let metadata: Record<string, any> =
    syntax === 'service_worker' ? { body_part: moduleName } : { main_module: moduleName };

  if (params.compatibilityDate !== undefined) {
    metadata.compatibility_date = params.compatibilityDate;
  }
  if (params.compatibilityFlags !== undefined) {
    metadata.compatibility_flags = params.compatibilityFlags;
  }
  if (params.bindings !== undefined) {
    metadata.bindings = params.bindings;
  }
  if (params.usageModel !== undefined) {
    metadata.usage_model = params.usageModel;
  }
  if (params.logpush !== undefined) {
    metadata.logpush = params.logpush;
  }
  if (params.observability !== undefined) {
    metadata.observability = {
      enabled: params.observability.enabled,
      head_sampling_rate: params.observability.headSamplingRate
    };
  }
  if (params.placementMode !== undefined) {
    metadata.placement = { mode: params.placementMode };
  }

  let annotations: Record<string, string> = {};
  if (params.message !== undefined) {
    annotations['workers/message'] = params.message;
  }
  if (params.tag !== undefined) {
    annotations['workers/tag'] = params.tag;
  }
  if (params.alias !== undefined) {
    annotations['workers/alias'] = params.alias;
  }
  if (Object.keys(annotations).length > 0) {
    metadata.annotations = annotations;
  }

  return {
    metadata,
    moduleName,
    syntax
  };
};

let buildScriptContentMetadata = (params: ScriptContentUpdateParams) => {
  let syntax = params.syntax ?? 'module';
  let moduleName = params.moduleName || defaultModuleName(syntax);
  return {
    metadata:
      syntax === 'service_worker' ? { body_part: moduleName } : { main_module: moduleName },
    moduleName,
    syntax
  };
};

let safeSegment = (value: string) => {
  if (
    typeof value !== 'string' ||
    value === '' ||
    value === '.' ||
    value === '..' ||
    /[/\\?#]/.test(value)
  ) {
    throw cloudflareWorkersServiceError('Invalid path segment.');
  }
  return encodeURIComponent(value);
};

export class CloudflareClient {
  private accountId: string;
  private http: ReturnType<typeof createAxios>;

  constructor(config: CloudflareAuthConfig) {
    this.accountId = config.accountId;

    let headers: Record<string, string> = {};
    if (config.authType === 'global_api_key' && config.email) {
      headers['X-Auth-Email'] = config.email;
      headers['X-Auth-Key'] = config.token;
    } else {
      headers.Authorization = `Bearer ${config.token}`;
    }

    this.http = createAxios({
      baseURL: 'https://api.cloudflare.com/client/v4',
      allowAbsoluteUrls: false,
      headers
    });

    this.http.interceptors.response.use(
      response => {
        if (isCloudflareEnvelopeFailure(response.data)) {
          throw cloudflareWorkersApiResponseError(response);
        }

        return response;
      },
      error => Promise.reject(cloudflareWorkersApiError(error))
    );
  }

  private get basePath() {
    return `/accounts/${safeSegment(this.accountId)}/workers`;
  }

  // =====================
  // Worker Scripts
  // =====================

  async listScripts() {
    let response = await this.http.get(`${this.basePath}/scripts`);
    return response.data.result;
  }

  async getScript(scriptName: string) {
    let response = await this.http.get(`${this.basePath}/scripts/${safeSegment(scriptName)}`);
    return response.data.result;
  }

  async getScriptContent(scriptName: string) {
    let response = await this.http.get(
      `${this.basePath}/scripts/${safeSegment(scriptName)}/content/v2`,
      {
        headers: {
          Accept: 'application/javascript, text/javascript, application/json, text/plain'
        },
        responseType: 'text',
        transformResponse: data => data
      }
    );
    return toDownloadedContent(response.data, response.headers, 'application/javascript');
  }

  async uploadWorkerModule(params: WorkerScriptUploadParams) {
    if (!params.scriptContent.trim()) {
      throw cloudflareWorkersServiceError('scriptContent must not be empty.');
    }

    let { metadata, moduleName, syntax } = buildUploadMetadata(params);
    let formData = new FormData();
    formData.append('metadata', JSON.stringify(metadata));
    appendWorkerFile(
      formData,
      moduleName,
      params.scriptContent,
      params.contentType || defaultContentType(syntax)
    );

    let response = await this.http.put(
      `${this.basePath}/scripts/${safeSegment(params.scriptName)}`,
      formData,
      {
        params: {
          bindings_inherit: params.bindingsInheritStrict ? 'strict' : undefined
        }
      }
    );
    return response.data.result;
  }

  async putScriptContent(params: ScriptContentUpdateParams) {
    if (!params.scriptContent.trim()) {
      throw cloudflareWorkersServiceError('scriptContent must not be empty.');
    }

    let { metadata, moduleName, syntax } = buildScriptContentMetadata(params);
    let formData = new FormData();
    formData.append('metadata', JSON.stringify(metadata));
    appendWorkerFile(
      formData,
      moduleName,
      params.scriptContent,
      params.contentType || defaultContentType(syntax)
    );

    let response = await this.http.put(
      `${this.basePath}/scripts/${safeSegment(params.scriptName)}/content`,
      formData
    );
    return response.data.result;
  }

  async deleteScript(scriptName: string, force?: boolean) {
    let params: Record<string, string> = {};
    if (force) {
      params.force = 'true';
    }
    let response = await this.http.delete(
      `${this.basePath}/scripts/${safeSegment(scriptName)}`,
      {
        params
      }
    );
    return response.data;
  }

  // =====================
  // Versions
  // =====================

  async listVersions(
    scriptName: string,
    options?: { page?: number; perPage?: number; deployable?: boolean }
  ) {
    let params: Record<string, string | number | boolean> = {};
    if (options?.page) params.page = options.page;
    if (options?.perPage) params.per_page = options.perPage;
    if (options?.deployable !== undefined) params.deployable = options.deployable;
    let response = await this.http.get(
      `${this.basePath}/scripts/${safeSegment(scriptName)}/versions`,
      {
        params
      }
    );
    return response.data.result;
  }

  async getVersion(scriptName: string, versionId: string) {
    let response = await this.http.get(
      `${this.basePath}/scripts/${safeSegment(scriptName)}/versions/${safeSegment(versionId)}`
    );
    return response.data.result;
  }

  async uploadVersion(params: WorkerScriptUploadParams) {
    if (!params.scriptContent.trim()) {
      throw cloudflareWorkersServiceError('scriptContent must not be empty.');
    }

    let { metadata, moduleName, syntax } = buildUploadMetadata(params, {
      versionUpload: true
    });
    let formData = new FormData();
    formData.append('metadata', JSON.stringify(metadata));
    appendWorkerFile(
      formData,
      moduleName,
      params.scriptContent,
      params.contentType || defaultContentType(syntax)
    );

    let response = await this.http.post(
      `${this.basePath}/scripts/${safeSegment(params.scriptName)}/versions`,
      formData,
      {
        params: {
          bindings_inherit: params.bindingsInheritStrict ? 'strict' : undefined
        }
      }
    );
    return response.data.result;
  }

  // =====================
  // Deployments
  // =====================

  async listDeployments(scriptName: string) {
    let response = await this.listDeploymentPage(scriptName);
    return response.result;
  }

  async listDeploymentPage(
    scriptName: string,
    params?: { since: string; until: string; page: number; per_page: number }
  ) {
    let response = await this.http.get(
      `${this.basePath}/scripts/${safeSegment(scriptName)}/deployments`,
      { params }
    );
    return response.data;
  }

  async getDeployment(scriptName: string, deploymentId: string) {
    let response = await this.http.get(
      `${this.basePath}/scripts/${safeSegment(scriptName)}/deployments/${safeSegment(deploymentId)}`
    );
    return response.data.result;
  }

  async createDeployment(
    scriptName: string,
    versions: Array<{ versionId: string; percentage: number }>,
    force?: boolean
  ) {
    let params: Record<string, string> = {};
    if (force) params.force = 'true';
    let response = await this.http.post(
      `${this.basePath}/scripts/${safeSegment(scriptName)}/deployments`,
      {
        strategy: 'percentage',
        versions: versions.map(v => ({ version_id: v.versionId, percentage: v.percentage }))
      },
      { params }
    );
    return response.data.result;
  }

  async deleteDeployment(scriptName: string, deploymentId: string) {
    let response = await this.http.delete(
      `${this.basePath}/scripts/${safeSegment(scriptName)}/deployments/${safeSegment(deploymentId)}`
    );
    return response.data;
  }

  // =====================
  // Secrets
  // =====================

  async listSecrets(scriptName: string) {
    let response = await this.http.get(
      `${this.basePath}/scripts/${safeSegment(scriptName)}/secrets`
    );
    return response.data.result;
  }

  async getSecret(scriptName: string, secretName: string) {
    let response = await this.http.get(
      `${this.basePath}/scripts/${safeSegment(scriptName)}/secrets/${safeSegment(secretName)}`
    );
    return response.data.result;
  }

  async putSecret(scriptName: string, name: string, value: string) {
    let response = await this.http.put(
      `${this.basePath}/scripts/${safeSegment(scriptName)}/secrets`,
      {
        name,
        text: value,
        type: 'secret_text'
      }
    );
    return response.data.result;
  }

  async deleteSecret(scriptName: string, secretName: string) {
    let response = await this.http.delete(
      `${this.basePath}/scripts/${safeSegment(scriptName)}/secrets/${safeSegment(secretName)}`
    );
    return response.data;
  }

  // =====================
  // Settings
  // =====================

  async getSettings(scriptName: string) {
    let response = await this.http.get(
      `${this.basePath}/scripts/${safeSegment(scriptName)}/settings`
    );
    return response.data.result;
  }

  async getScriptSettings(scriptName: string) {
    let response = await this.http.get(
      `${this.basePath}/scripts/${safeSegment(scriptName)}/script-settings`
    );
    return response.data.result;
  }

  async patchScriptSettings(scriptName: string, settings: Record<string, any>) {
    let response = await this.http.patch(
      `${this.basePath}/scripts/${safeSegment(scriptName)}/script-settings`,
      settings
    );
    return response.data.result;
  }

  // =====================
  // Cron Triggers (Schedules)
  // =====================

  async getSchedules(scriptName: string) {
    let response = await this.http.get(
      `${this.basePath}/scripts/${safeSegment(scriptName)}/schedules`
    );
    return response.data.result;
  }

  async updateSchedules(scriptName: string, schedules: Array<{ cron: string }>) {
    let response = await this.http.put(
      `${this.basePath}/scripts/${safeSegment(scriptName)}/schedules`,
      schedules
    );
    return response.data.result;
  }

  // =====================
  // Custom Domains
  // =====================

  async listDomains() {
    let response = await this.http.get(`${this.basePath}/domains`);
    return response.data.result;
  }

  async getDomain(domainId: string) {
    let response = await this.http.get(`${this.basePath}/domains/${safeSegment(domainId)}`);
    return response.data.result;
  }

  async attachDomain(hostname: string, service: string, zoneId: string, environment?: string) {
    let response = await this.http.put(`${this.basePath}/domains`, {
      hostname,
      service,
      zone_id: zoneId,
      environment: environment || 'production'
    });
    return response.data.result;
  }

  async detachDomain(domainId: string) {
    let response = await this.http.delete(`${this.basePath}/domains/${safeSegment(domainId)}`);
    return response.data;
  }

  // =====================
  // Routes (Zone-scoped)
  // =====================

  async listRoutes(zoneId: string) {
    let response = await this.http.get(`/zones/${safeSegment(zoneId)}/workers/routes`);
    return response.data.result;
  }

  async getRoute(zoneId: string, routeId: string) {
    let response = await this.http.get(
      `/zones/${safeSegment(zoneId)}/workers/routes/${safeSegment(routeId)}`
    );
    return response.data.result;
  }

  async createRoute(zoneId: string, pattern: string, scriptName: string) {
    let response = await this.http.post(`/zones/${safeSegment(zoneId)}/workers/routes`, {
      pattern,
      script: scriptName
    });
    return response.data.result;
  }

  async updateRoute(zoneId: string, routeId: string, pattern: string, scriptName: string) {
    let response = await this.http.put(
      `/zones/${safeSegment(zoneId)}/workers/routes/${safeSegment(routeId)}`,
      {
        pattern,
        script: scriptName
      }
    );
    return response.data.result;
  }

  async deleteRoute(zoneId: string, routeId: string) {
    let response = await this.http.delete(
      `/zones/${safeSegment(zoneId)}/workers/routes/${safeSegment(routeId)}`
    );
    return response.data;
  }

  // =====================
  // Subdomain
  // =====================

  async getSubdomain() {
    let response = await this.http.get(`${this.basePath}/subdomain`);
    return response.data.result;
  }

  async updateSubdomain(subdomain: string) {
    let response = await this.http.put(`${this.basePath}/subdomain`, { subdomain });
    return response.data.result;
  }

  async getScriptSubdomain(scriptName: string) {
    let response = await this.http.get(
      `${this.basePath}/scripts/${safeSegment(scriptName)}/subdomain`
    );
    return response.data.result;
  }

  async setScriptSubdomain(scriptName: string, enabled: boolean, previewsEnabled?: boolean) {
    let response = await this.http.post(
      `${this.basePath}/scripts/${safeSegment(scriptName)}/subdomain`,
      {
        enabled,
        previews_enabled: previewsEnabled ?? false
      }
    );
    return response.data.result;
  }

  // =====================
  // Tails
  // =====================

  async listTails(scriptName: string) {
    let response = await this.http.get(
      `${this.basePath}/scripts/${safeSegment(scriptName)}/tails`
    );
    return response.data.result;
  }

  async createTail(scriptName: string) {
    let response = await this.http.post(
      `${this.basePath}/scripts/${safeSegment(scriptName)}/tails`
    );
    return response.data.result;
  }

  async deleteTail(scriptName: string, tailId: string) {
    let response = await this.http.delete(
      `${this.basePath}/scripts/${safeSegment(scriptName)}/tails/${safeSegment(tailId)}`
    );
    return response.data;
  }

  // =====================
  // Observability / Telemetry
  // =====================

  async queryTelemetry(query: Record<string, any>) {
    let response = await this.http.post(
      `${this.basePath}/observability/telemetry/query`,
      query
    );
    return response.data.result;
  }

  async listTelemetryKeys(body?: Record<string, any>) {
    let response = await this.http.post(
      `${this.basePath}/observability/telemetry/keys`,
      body || {}
    );
    return response.data.result;
  }

  // =====================
  // Account Settings
  // =====================

  async getAccountSettings() {
    let response = await this.http.get(`${this.basePath}/account-settings`);
    return response.data.result;
  }

  async updateAccountSettings(settings: {
    defaultUsageModel?: string;
    greenCompute?: boolean;
  }) {
    let body: Record<string, any> = {};
    if (settings.defaultUsageModel !== undefined)
      body.default_usage_model = settings.defaultUsageModel;
    if (settings.greenCompute !== undefined) body.green_compute = settings.greenCompute;
    let response = await this.http.put(`${this.basePath}/account-settings`, body);
    return response.data.result;
  }
}
