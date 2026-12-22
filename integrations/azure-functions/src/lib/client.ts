import { createAxios, parseWithServiceError } from 'slates';
import { z } from 'zod';
import { activityScopeSchema, functionAppResourceId } from './activity-scope';
import { azureFunctionsApiError, azureFunctionsServiceError } from './errors';

let API_VERSION = '2024-04-01';
let ACTIVITY_LOG_API_VERSION = '2015-04-01';
let HOST_FUNCTION_KEY_TYPE = 'functionKeys';

let isFunctionApp = (app: { kind?: string }) =>
  typeof app.kind === 'string' && app.kind.toLowerCase().includes('functionapp');

let normalizeAxiosHeaders = (headers: unknown): Record<string, string> => {
  let raw =
    typeof (headers as { toJSON?: () => Record<string, unknown> })?.toJSON === 'function'
      ? (headers as { toJSON: () => Record<string, unknown> }).toJSON()
      : (headers as Record<string, unknown>);

  return Object.fromEntries(
    Object.entries(raw ?? {}).map(([key, value]) => [
      key,
      Array.isArray(value) ? value.join(', ') : String(value)
    ])
  );
};

let ARM_ORIGIN = 'https://management.azure.com';

let hasControlChars = (value: string) =>
  [...value].some(char => {
    let code = char.charCodeAt(0);
    return code < 0x20 || code === 0x7f;
  });

let safeSegment = (value: string) => {
  if (
    typeof value !== 'string' ||
    value === '' ||
    value === '.' ||
    value === '..' ||
    /[/\\]/.test(value) ||
    hasControlChars(value)
  ) {
    throw azureFunctionsServiceError('Invalid path segment.');
  }
  return encodeURIComponent(value);
};

let safeRoutePath = (value: string) => {
  if (typeof value !== 'string' || value === '') {
    throw azureFunctionsServiceError('Invalid function route.');
  }
  return value
    .split('/')
    .map(segment => {
      if (
        segment === '' ||
        segment === '.' ||
        segment === '..' ||
        segment.includes('\\') ||
        hasControlChars(segment)
      ) {
        throw azureFunctionsServiceError(
          'Invalid function route: segments must not be empty, ".", "..", or contain backslashes.'
        );
      }
      return encodeURIComponent(segment);
    })
    .join('/');
};

let toRelativeArmPath = (nextLink: string) => {
  let parsed: URL;
  try {
    parsed = new URL(nextLink, `${ARM_ORIGIN}/`);
  } catch {
    throw azureFunctionsServiceError('Invalid nextLink.');
  }
  if (parsed.origin !== ARM_ORIGIN || parsed.username || parsed.password || parsed.hash) {
    throw azureFunctionsServiceError(
      'Refusing to follow nextLink outside of management.azure.com.'
    );
  }
  return parsed.pathname + parsed.search;
};

export class ArmClient {
  private axios: ReturnType<typeof createAxios>;
  private subscriptionId: string;
  private resourceGroupName: string;

  constructor(config: { token: string; subscriptionId: string; resourceGroupName: string }) {
    this.subscriptionId = config.subscriptionId;
    this.resourceGroupName = config.resourceGroupName;
    this.axios = createAxios({
      baseURL: 'https://management.azure.com',
      allowAbsoluteUrls: false,
      headers: {
        Authorization: `Bearer ${config.token}`,
        'Content-Type': 'application/json'
      },
      params: {
        'api-version': API_VERSION
      }
    });
    this.axios.interceptors.response.use(
      response => response,
      error => Promise.reject(azureFunctionsApiError(error))
    );
  }

  private basePath(): string {
    return `/subscriptions/${safeSegment(this.subscriptionId)}/resourceGroups/${safeSegment(this.resourceGroupName)}/providers/Microsoft.Web/sites`;
  }

  private async paginate<T = any>(
    initialUrl: string,
    filter?: (item: T) => boolean
  ): Promise<T[]> {
    let results: T[] = [];
    let url: string | null = initialUrl;

    while (url) {
      let response: { data: { value?: T[]; nextLink?: string } } = await this.axios.get(url, {
        params: {}
      });
      let page: T[] = response.data.value ?? [];
      results.push(...(filter ? page.filter(filter) : page));
      url = response.data.nextLink ? toRelativeArmPath(response.data.nextLink) : null;
    }

    return results;
  }

  // ── Function App Management ──

  async listFunctionApps(): Promise<any[]> {
    return this.paginate<any>(this.basePath(), isFunctionApp);
  }

  async listAllFunctionAppsInSubscription(): Promise<any[]> {
    return this.paginate<any>(
      `/subscriptions/${safeSegment(this.subscriptionId)}/providers/Microsoft.Web/sites`,
      isFunctionApp
    );
  }

  async getFunctionApp(appName: string): Promise<any> {
    let response = await this.axios.get(`${this.basePath()}/${safeSegment(appName)}`);
    return response.data;
  }

  async createOrUpdateFunctionApp(appName: string, body: any): Promise<any> {
    let response = await this.axios.put(`${this.basePath()}/${safeSegment(appName)}`, body);
    return response.data;
  }

  async updateFunctionApp(appName: string, body: any): Promise<any> {
    let response = await this.axios.patch(`${this.basePath()}/${safeSegment(appName)}`, body);
    return response.data;
  }

  async deleteFunctionApp(appName: string): Promise<void> {
    await this.axios.delete(`${this.basePath()}/${safeSegment(appName)}`);
  }

  async startFunctionApp(appName: string): Promise<void> {
    await this.axios.post(`${this.basePath()}/${safeSegment(appName)}/start`);
  }

  async stopFunctionApp(appName: string): Promise<void> {
    await this.axios.post(`${this.basePath()}/${safeSegment(appName)}/stop`);
  }

  async restartFunctionApp(appName: string): Promise<void> {
    await this.axios.post(`${this.basePath()}/${safeSegment(appName)}/restart`);
  }

  // ── Individual Function Management ──

  async listFunctions(appName: string): Promise<any[]> {
    return this.paginate<any>(`${this.basePath()}/${safeSegment(appName)}/functions`);
  }

  async getFunction(appName: string, functionName: string): Promise<any> {
    let response = await this.axios.get(
      `${this.basePath()}/${safeSegment(appName)}/functions/${safeSegment(functionName)}`
    );
    return response.data;
  }

  async createFunction(appName: string, functionName: string, body: any): Promise<any> {
    let response = await this.axios.put(
      `${this.basePath()}/${safeSegment(appName)}/functions/${safeSegment(functionName)}`,
      body
    );
    return response.data;
  }

  async deleteFunction(appName: string, functionName: string): Promise<void> {
    await this.axios.delete(
      `${this.basePath()}/${safeSegment(appName)}/functions/${safeSegment(functionName)}`
    );
  }

  // ── Key Management ──

  async listFunctionKeys(appName: string, functionName: string): Promise<any> {
    let response = await this.axios.post(
      `${this.basePath()}/${safeSegment(appName)}/functions/${safeSegment(functionName)}/listkeys`
    );
    return response.data;
  }

  async createOrUpdateFunctionKey(
    appName: string,
    functionName: string,
    keyName: string,
    keyValue?: string
  ): Promise<any> {
    let body: any = { properties: {} };
    if (keyValue) {
      body.properties.value = keyValue;
    }
    let response = await this.axios.put(
      `${this.basePath()}/${safeSegment(appName)}/functions/${safeSegment(functionName)}/keys/${safeSegment(keyName)}`,
      body
    );
    return response.data;
  }

  async deleteFunctionKey(
    appName: string,
    functionName: string,
    keyName: string
  ): Promise<void> {
    await this.axios.delete(
      `${this.basePath()}/${safeSegment(appName)}/functions/${safeSegment(functionName)}/keys/${safeSegment(keyName)}`
    );
  }

  async listHostKeys(appName: string): Promise<any> {
    let response = await this.axios.post(
      `${this.basePath()}/${safeSegment(appName)}/host/default/listkeys`
    );
    return response.data;
  }

  async createOrUpdateHostKey(
    appName: string,
    keyName: string,
    keyValue?: string
  ): Promise<any> {
    let body: any = { properties: {} };
    if (keyValue) {
      body.properties.value = keyValue;
    }
    let response = await this.axios.put(
      `${this.basePath()}/${safeSegment(appName)}/host/default/${HOST_FUNCTION_KEY_TYPE}/${safeSegment(keyName)}`,
      body
    );
    return response.data;
  }

  async deleteHostKey(appName: string, keyName: string): Promise<void> {
    await this.axios.delete(
      `${this.basePath()}/${safeSegment(appName)}/host/default/${HOST_FUNCTION_KEY_TYPE}/${safeSegment(keyName)}`
    );
  }

  // ── Application Settings ──

  async listApplicationSettings(appName: string): Promise<any> {
    let response = await this.axios.post(
      `${this.basePath()}/${safeSegment(appName)}/config/appsettings/list`
    );
    return response.data;
  }

  async updateApplicationSettings(
    appName: string,
    settings: Record<string, string>
  ): Promise<any> {
    let response = await this.axios.put(
      `${this.basePath()}/${safeSegment(appName)}/config/appsettings`,
      {
        properties: settings
      }
    );
    return response.data;
  }

  async getConfiguration(appName: string): Promise<any> {
    let response = await this.axios.get(
      `${this.basePath()}/${safeSegment(appName)}/config/web`
    );
    return response.data;
  }

  async updateConfiguration(appName: string, siteConfig: any): Promise<any> {
    let response = await this.axios.patch(
      `${this.basePath()}/${safeSegment(appName)}/config/web`,
      {
        properties: siteConfig
      }
    );
    return response.data;
  }

  // ── Deployment Slot Management ──

  async listSlots(appName: string): Promise<any[]> {
    return this.paginate<any>(`${this.basePath()}/${safeSegment(appName)}/slots`);
  }

  async getSlot(appName: string, slotName: string): Promise<any> {
    let response = await this.axios.get(
      `${this.basePath()}/${safeSegment(appName)}/slots/${safeSegment(slotName)}`
    );
    return response.data;
  }

  async createOrUpdateSlot(appName: string, slotName: string, body: any): Promise<any> {
    let response = await this.axios.put(
      `${this.basePath()}/${safeSegment(appName)}/slots/${safeSegment(slotName)}`,
      body
    );
    return response.data;
  }

  async deleteSlot(appName: string, slotName: string): Promise<void> {
    await this.axios.delete(
      `${this.basePath()}/${safeSegment(appName)}/slots/${safeSegment(slotName)}`
    );
  }

  async swapSlotWithProduction(appName: string, slotName: string): Promise<void> {
    await this.axios.post(`${this.basePath()}/${safeSegment(appName)}/slotsswap`, {
      targetSlot: slotName
    });
  }

  async swapSlots(
    appName: string,
    sourceSlotName: string,
    targetSlotName: string
  ): Promise<void> {
    await this.axios.post(
      `${this.basePath()}/${safeSegment(appName)}/slots/${safeSegment(sourceSlotName)}/slotsswap`,
      {
        targetSlot: targetSlotName
      }
    );
  }

  // ── Deployment Management ──

  async listDeployments(appName: string): Promise<any[]> {
    return this.paginate<any>(`${this.basePath()}/${safeSegment(appName)}/deployments`);
  }

  async getDeployment(appName: string, deploymentId: string): Promise<any> {
    let response = await this.axios.get(
      `${this.basePath()}/${safeSegment(appName)}/deployments/${safeSegment(deploymentId)}`
    );
    return response.data;
  }

  // ── Monitoring ──

  async listAppActivityLogPage(
    appName: string,
    options: { from: string; to: string; nextLink?: string }
  ): Promise<unknown> {
    let scope = parseWithServiceError(
      activityScopeSchema,
      {
        subscriptionId: this.subscriptionId,
        resourceGroupName: this.resourceGroupName,
        appName
      },
      'Invalid Azure subscription, resource group, or function app name.'
    );
    let path = `/subscriptions/${scope.subscriptionId}/providers/Microsoft.Insights/eventtypes/management/values`;
    let url = new URL(path, ARM_ORIGIN);
    if (options.nextLink) {
      url = new URL(toRelativeArmPath(options.nextLink), ARM_ORIGIN);
      if (url.pathname.toLowerCase() !== path.toLowerCase()) {
        throw azureFunctionsServiceError(
          'The Activity Log continuation changed subscriptions or endpoints.'
        );
      }
    } else {
      let timestamp = z.iso.datetime();
      let from = parseWithServiceError(
        timestamp,
        options.from,
        'Invalid Activity Log start time.'
      );
      let to = parseWithServiceError(timestamp, options.to, 'Invalid Activity Log end time.');
      url.searchParams.set(
        '$filter',
        `eventTimestamp ge '${from}' and eventTimestamp le '${to}' and resourceUri eq '${functionAppResourceId(scope)}'`
      );
      url.searchParams.set(
        '$select',
        'eventDataId,eventTimestamp,resourceId,operationName,status,correlationId'
      );
    }
    url.searchParams.set('api-version', ACTIVITY_LOG_API_VERSION);
    let response = await this.axios.get(url.pathname + url.search, {
      params: { 'api-version': null },
      maxRedirects: 0,
      maxContentLength: 2 * 1024 * 1024,
      timeout: 5000
    });
    return response.data;
  }

  async getHostStatus(appName: string): Promise<any> {
    let response = await this.axios.get(
      `${this.basePath()}/${safeSegment(appName)}/host/default/properties/status`
    );
    return response.data;
  }

  async syncFunctionTriggers(appName: string): Promise<void> {
    await this.axios.post(`${this.basePath()}/${safeSegment(appName)}/syncfunctiontriggers`);
  }
}

export class RuntimeClient {
  private axios: ReturnType<typeof createAxios>;

  constructor(config: { appName: string; functionKey: string }) {
    if (!/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,58}[A-Za-z0-9])?$/.test(config.appName)) {
      throw azureFunctionsServiceError('Invalid function app name.');
    }
    this.axios = createAxios({
      baseURL: `https://${config.appName}.azurewebsites.net`,
      allowAbsoluteUrls: false,
      headers: {
        'x-functions-key': config.functionKey
      }
    });
  }

  async invokeFunction(
    functionName: string,
    method: string,
    body?: any,
    queryParams?: Record<string, string>,
    headers?: Record<string, string>
  ): Promise<{ status: number; data: any; headers: Record<string, string> }> {
    let response = await this.axios.request({
      url: `/api/${safeRoutePath(functionName)}`,
      method: method as any,
      data: body,
      params: queryParams,
      headers: headers || {},
      validateStatus: () => true
    });

    return {
      status: response.status,
      data: response.data,
      headers: normalizeAxiosHeaders(response.headers)
    };
  }

  async getAdminHostStatus(): Promise<any> {
    let response = await this.axios.get('/admin/host/status');
    return response.data;
  }
}
