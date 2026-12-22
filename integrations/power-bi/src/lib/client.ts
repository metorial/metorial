import { createApiServiceError, createAxios, parseWithServiceError } from 'slates';
import { z } from 'zod';

export interface PowerBIClientConfig {
  token: string;
}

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
      reason: 'power_bi_invalid_path_segment'
    });
  }
  return encodeURIComponent(value);
};

export class PowerBIClient {
  private http: ReturnType<typeof createAxios>;

  constructor(config: PowerBIClientConfig) {
    this.http = createAxios({
      baseURL: 'https://api.powerbi.com/v1.0/myorg',
      allowAbsoluteUrls: false
    });
    this.http.defaults.headers.common.Authorization = `Bearer ${config.token}`;
  }

  // ─── Workspaces (Groups) ───────────────────────────────────────

  async listWorkspaces(): Promise<any[]> {
    let response = await this.http.get('/groups', {
      params: { $top: 1000 }
    });
    return response.data.value || [];
  }

  async getWorkspace(workspaceId: string): Promise<any> {
    let response = await this.http.get(`/groups/${safeSegment(workspaceId)}`);
    return response.data;
  }

  async createWorkspace(name: string): Promise<any> {
    let response = await this.http.post('/groups', { name });
    return response.data;
  }

  async deleteWorkspace(workspaceId: string): Promise<void> {
    await this.http.delete(`/groups/${safeSegment(workspaceId)}`);
  }

  async listWorkspaceUsers(workspaceId: string): Promise<any[]> {
    let response = await this.http.get(`/groups/${safeSegment(workspaceId)}/users`);
    return response.data.value || [];
  }

  async addWorkspaceUser(
    workspaceId: string,
    emailAddress: string,
    groupUserAccessRight: string
  ): Promise<void> {
    await this.http.post(`/groups/${safeSegment(workspaceId)}/users`, {
      emailAddress,
      groupUserAccessRight
    });
  }

  async updateWorkspaceUser(
    workspaceId: string,
    emailAddress: string,
    groupUserAccessRight: string
  ): Promise<void> {
    await this.http.put(`/groups/${safeSegment(workspaceId)}/users`, {
      emailAddress,
      groupUserAccessRight
    });
  }

  async deleteWorkspaceUser(workspaceId: string, userId: string): Promise<void> {
    await this.http.delete(`/groups/${safeSegment(workspaceId)}/users/${safeSegment(userId)}`);
  }

  // ─── Datasets ──────────────────────────────────────────────────

  async listDatasets(workspaceId?: string): Promise<any[]> {
    let path = workspaceId ? `/groups/${safeSegment(workspaceId)}/datasets` : '/datasets';
    let response = await this.http.get(path);
    return response.data.value || [];
  }

  async getDataset(datasetId: string, workspaceId?: string): Promise<any> {
    let path = workspaceId
      ? `/groups/${safeSegment(workspaceId)}/datasets/${safeSegment(datasetId)}`
      : `/datasets/${safeSegment(datasetId)}`;
    let response = await this.http.get(path);
    return response.data;
  }

  async deleteDataset(datasetId: string, workspaceId?: string): Promise<void> {
    let path = workspaceId
      ? `/groups/${safeSegment(workspaceId)}/datasets/${safeSegment(datasetId)}`
      : `/datasets/${safeSegment(datasetId)}`;
    await this.http.delete(path);
  }

  async refreshDataset(datasetId: string, workspaceId?: string): Promise<void> {
    let path = workspaceId
      ? `/groups/${safeSegment(workspaceId)}/datasets/${safeSegment(datasetId)}/refreshes`
      : `/datasets/${safeSegment(datasetId)}/refreshes`;
    await this.http.post(path, {});
  }

  async getRefreshHistory(
    datasetId: string,
    workspaceId?: string,
    top?: number
  ): Promise<any[]> {
    let path = workspaceId
      ? `/groups/${safeSegment(workspaceId)}/datasets/${safeSegment(datasetId)}/refreshes`
      : `/datasets/${safeSegment(datasetId)}/refreshes`;
    let response = await this.http.get(path, {
      params: top ? { $top: top } : undefined
    });
    return parseWithServiceError(
      z.object({ value: z.array(z.unknown()) }),
      response.data,
      'Power BI returned an invalid refresh history response.',
      { reason: 'power_bi_refresh_history_invalid' }
    ).value;
  }

  async getDatasetParameters(datasetId: string, workspaceId?: string): Promise<any[]> {
    let path = workspaceId
      ? `/groups/${safeSegment(workspaceId)}/datasets/${safeSegment(datasetId)}/parameters`
      : `/datasets/${safeSegment(datasetId)}/parameters`;
    let response = await this.http.get(path);
    return response.data.value || [];
  }

  async updateDatasetParameters(
    datasetId: string,
    parameters: Array<{ name: string; newValue: string }>,
    workspaceId?: string
  ): Promise<void> {
    let path = workspaceId
      ? `/groups/${safeSegment(workspaceId)}/datasets/${safeSegment(datasetId)}/Default.UpdateParameters`
      : `/datasets/${safeSegment(datasetId)}/Default.UpdateParameters`;
    await this.http.post(path, {
      updateDetails: parameters
    });
  }

  async getDatasources(datasetId: string, workspaceId?: string): Promise<any[]> {
    let path = workspaceId
      ? `/groups/${safeSegment(workspaceId)}/datasets/${safeSegment(datasetId)}/datasources`
      : `/datasets/${safeSegment(datasetId)}/datasources`;
    let response = await this.http.get(path);
    return response.data.value || [];
  }

  async takeOverDataset(datasetId: string, workspaceId?: string): Promise<void> {
    let path = workspaceId
      ? `/groups/${safeSegment(workspaceId)}/datasets/${safeSegment(datasetId)}/Default.TakeOver`
      : `/datasets/${safeSegment(datasetId)}/Default.TakeOver`;
    await this.http.post(path, {});
  }

  async getRefreshSchedule(datasetId: string, workspaceId?: string): Promise<any> {
    let path = workspaceId
      ? `/groups/${safeSegment(workspaceId)}/datasets/${safeSegment(datasetId)}/refreshSchedule`
      : `/datasets/${safeSegment(datasetId)}/refreshSchedule`;
    let response = await this.http.get(path);
    return response.data;
  }

  async updateRefreshSchedule(
    datasetId: string,
    schedule: any,
    workspaceId?: string
  ): Promise<void> {
    let path = workspaceId
      ? `/groups/${safeSegment(workspaceId)}/datasets/${safeSegment(datasetId)}/refreshSchedule`
      : `/datasets/${safeSegment(datasetId)}/refreshSchedule`;
    await this.http.patch(path, { value: schedule });
  }

  // ─── Push Datasets ────────────────────────────────────────────

  async createPushDataset(dataset: any, workspaceId?: string): Promise<any> {
    let path = workspaceId ? `/groups/${safeSegment(workspaceId)}/datasets` : '/datasets';
    let response = await this.http.post(path, dataset, {
      params: { defaultRetentionPolicy: 'basicFIFO' }
    });
    return response.data;
  }

  async pushRows(
    datasetId: string,
    tableName: string,
    rows: any[],
    workspaceId?: string
  ): Promise<void> {
    let path = workspaceId
      ? `/groups/${safeSegment(workspaceId)}/datasets/${safeSegment(datasetId)}/tables/${safeSegment(tableName)}/rows`
      : `/datasets/${safeSegment(datasetId)}/tables/${safeSegment(tableName)}/rows`;
    await this.http.post(path, { rows });
  }

  async deleteRows(datasetId: string, tableName: string, workspaceId?: string): Promise<void> {
    let path = workspaceId
      ? `/groups/${safeSegment(workspaceId)}/datasets/${safeSegment(datasetId)}/tables/${safeSegment(tableName)}/rows`
      : `/datasets/${safeSegment(datasetId)}/tables/${safeSegment(tableName)}/rows`;
    await this.http.delete(path);
  }

  async getDatasetTables(datasetId: string, workspaceId?: string): Promise<any[]> {
    let path = workspaceId
      ? `/groups/${safeSegment(workspaceId)}/datasets/${safeSegment(datasetId)}/tables`
      : `/datasets/${safeSegment(datasetId)}/tables`;
    let response = await this.http.get(path);
    return response.data.value || [];
  }

  // ─── Reports ───────────────────────────────────────────────────

  async listReports(workspaceId?: string): Promise<any[]> {
    let path = workspaceId ? `/groups/${safeSegment(workspaceId)}/reports` : '/reports';
    let response = await this.http.get(path);
    return response.data.value || [];
  }

  async getReport(reportId: string, workspaceId?: string): Promise<any> {
    let path = workspaceId
      ? `/groups/${safeSegment(workspaceId)}/reports/${safeSegment(reportId)}`
      : `/reports/${safeSegment(reportId)}`;
    let response = await this.http.get(path);
    return response.data;
  }

  async deleteReport(reportId: string, workspaceId?: string): Promise<void> {
    let path = workspaceId
      ? `/groups/${safeSegment(workspaceId)}/reports/${safeSegment(reportId)}`
      : `/reports/${safeSegment(reportId)}`;
    await this.http.delete(path);
  }

  async cloneReport(
    reportId: string,
    cloneBody: { name: string; targetWorkspaceId?: string; targetModelId?: string },
    workspaceId?: string
  ): Promise<any> {
    let path = workspaceId
      ? `/groups/${safeSegment(workspaceId)}/reports/${safeSegment(reportId)}/Clone`
      : `/reports/${safeSegment(reportId)}/Clone`;
    let response = await this.http.post(path, cloneBody);
    return response.data;
  }

  async rebindReport(
    reportId: string,
    datasetId: string,
    workspaceId?: string
  ): Promise<void> {
    let path = workspaceId
      ? `/groups/${safeSegment(workspaceId)}/reports/${safeSegment(reportId)}/Rebind`
      : `/reports/${safeSegment(reportId)}/Rebind`;
    await this.http.post(path, { datasetId });
  }

  async getReportPages(reportId: string, workspaceId?: string): Promise<any[]> {
    let path = workspaceId
      ? `/groups/${safeSegment(workspaceId)}/reports/${safeSegment(reportId)}/pages`
      : `/reports/${safeSegment(reportId)}/pages`;
    let response = await this.http.get(path);
    return response.data.value || [];
  }

  async exportReport(reportId: string, exportConfig: any, workspaceId?: string): Promise<any> {
    let path = workspaceId
      ? `/groups/${safeSegment(workspaceId)}/reports/${safeSegment(reportId)}/ExportTo`
      : `/reports/${safeSegment(reportId)}/ExportTo`;
    let response = await this.http.post(path, exportConfig);
    return response.data;
  }

  async getExportStatus(
    reportId: string,
    exportId: string,
    workspaceId?: string
  ): Promise<any> {
    let path = workspaceId
      ? `/groups/${safeSegment(workspaceId)}/reports/${safeSegment(reportId)}/exports/${safeSegment(exportId)}`
      : `/reports/${safeSegment(reportId)}/exports/${safeSegment(exportId)}`;
    let response = await this.http.get(path);
    return response.data;
  }

  // ─── Dashboards ────────────────────────────────────────────────

  async listDashboards(workspaceId?: string): Promise<any[]> {
    let path = workspaceId ? `/groups/${safeSegment(workspaceId)}/dashboards` : '/dashboards';
    let response = await this.http.get(path);
    return response.data.value || [];
  }

  async getDashboard(dashboardId: string, workspaceId?: string): Promise<any> {
    let path = workspaceId
      ? `/groups/${safeSegment(workspaceId)}/dashboards/${safeSegment(dashboardId)}`
      : `/dashboards/${safeSegment(dashboardId)}`;
    let response = await this.http.get(path);
    return response.data;
  }

  async getDashboardTiles(dashboardId: string, workspaceId?: string): Promise<any[]> {
    let path = workspaceId
      ? `/groups/${safeSegment(workspaceId)}/dashboards/${safeSegment(dashboardId)}/tiles`
      : `/dashboards/${safeSegment(dashboardId)}/tiles`;
    let response = await this.http.get(path);
    return response.data.value || [];
  }

  async cloneDashboard(
    dashboardId: string,
    name: string,
    targetWorkspaceId?: string
  ): Promise<any> {
    let body: any = { name };
    if (targetWorkspaceId) {
      body.targetWorkspaceId = targetWorkspaceId;
    }
    let response = await this.http.post(`/dashboards/${safeSegment(dashboardId)}/Clone`, body);
    return response.data;
  }

  // ─── DAX Query ─────────────────────────────────────────────────

  async executeDaxQuery(datasetId: string, query: string, workspaceId?: string): Promise<any> {
    let path = workspaceId
      ? `/groups/${safeSegment(workspaceId)}/datasets/${safeSegment(datasetId)}/executeQueries`
      : `/datasets/${safeSegment(datasetId)}/executeQueries`;
    let response = await this.http.post(path, {
      queries: [{ query }],
      serializerSettings: { includeNulls: true }
    });
    return response.data;
  }

  // ─── Embed Tokens ──────────────────────────────────────────────

  async generateEmbedToken(body: any): Promise<any> {
    let response = await this.http.post('/GenerateToken', body);
    return response.data;
  }

  async generateReportEmbedToken(
    reportId: string,
    body: any,
    workspaceId?: string
  ): Promise<any> {
    let path = workspaceId
      ? `/groups/${safeSegment(workspaceId)}/reports/${safeSegment(reportId)}/GenerateToken`
      : `/reports/${safeSegment(reportId)}/GenerateToken`;
    let response = await this.http.post(path, body);
    return response.data;
  }

  async generateDashboardEmbedToken(
    dashboardId: string,
    body: any,
    workspaceId?: string
  ): Promise<any> {
    let path = workspaceId
      ? `/groups/${safeSegment(workspaceId)}/dashboards/${safeSegment(dashboardId)}/GenerateToken`
      : `/dashboards/${safeSegment(dashboardId)}/GenerateToken`;
    let response = await this.http.post(path, body);
    return response.data;
  }

  // ─── Imports ───────────────────────────────────────────────────

  async getImports(workspaceId?: string): Promise<any[]> {
    let path = workspaceId ? `/groups/${safeSegment(workspaceId)}/imports` : '/imports';
    let response = await this.http.get(path);
    return response.data.value || [];
  }

  async getImport(importId: string, workspaceId?: string): Promise<any> {
    let path = workspaceId
      ? `/groups/${safeSegment(workspaceId)}/imports/${safeSegment(importId)}`
      : `/imports/${safeSegment(importId)}`;
    let response = await this.http.get(path);
    return response.data;
  }

  // ─── Dataflows ─────────────────────────────────────────────────

  async listDataflows(workspaceId: string): Promise<any[]> {
    let response = await this.http.get(`/groups/${safeSegment(workspaceId)}/dataflows`);
    return response.data.value || [];
  }

  async getDataflow(workspaceId: string, dataflowId: string): Promise<any> {
    let response = await this.http.get(
      `/groups/${safeSegment(workspaceId)}/dataflows/${safeSegment(dataflowId)}`
    );
    return response.data;
  }

  async refreshDataflow(workspaceId: string, dataflowId: string): Promise<void> {
    await this.http.post(
      `/groups/${safeSegment(workspaceId)}/dataflows/${safeSegment(dataflowId)}/refreshes`,
      {
        notifyOption: 'NoNotification'
      }
    );
  }

  async getDataflowDatasources(workspaceId: string, dataflowId: string): Promise<any[]> {
    let response = await this.http.get(
      `/groups/${safeSegment(workspaceId)}/dataflows/${safeSegment(dataflowId)}/datasources`
    );
    return response.data.value || [];
  }

  // ─── Deployment Pipelines ──────────────────────────────────────

  async listPipelines(): Promise<any[]> {
    let response = await this.http.get('/pipelines');
    return response.data.value || [];
  }

  async getPipeline(pipelineId: string): Promise<any> {
    let response = await this.http.get(`/pipelines/${safeSegment(pipelineId)}`, {
      params: { $expand: 'stages' }
    });
    return response.data;
  }

  async getPipelineStages(pipelineId: string): Promise<any[]> {
    let response = await this.http.get(`/pipelines/${safeSegment(pipelineId)}/stages`);
    return response.data.value || [];
  }

  async getPipelineStageArtifacts(pipelineId: string, stageOrder: number): Promise<any> {
    if (!Number.isSafeInteger(stageOrder) || stageOrder < 0) {
      throw createApiServiceError('Invalid pipeline stage order.', {
        reason: 'power_bi_invalid_stage_order'
      });
    }
    let response = await this.http.get(
      `/pipelines/${safeSegment(pipelineId)}/stages/${stageOrder}/artifacts`
    );
    return response.data;
  }

  async deployPipelineStage(pipelineId: string, body: any): Promise<any> {
    let response = await this.http.post(
      `/pipelines/${safeSegment(pipelineId)}/deployAll`,
      body
    );
    let data = response.data;
    if (Array.isArray(data?.value)) {
      return data.value[0] || {};
    }
    return data;
  }

  async getPipelineOperations(pipelineId: string): Promise<any[]> {
    let response = await this.http.get(`/pipelines/${safeSegment(pipelineId)}/operations`);
    return response.data.value || [];
  }

  // ─── Gateways ──────────────────────────────────────────────────

  async listGateways(): Promise<any[]> {
    let response = await this.http.get('/gateways');
    return response.data.value || [];
  }

  async getGateway(gatewayId: string): Promise<any> {
    let response = await this.http.get(`/gateways/${safeSegment(gatewayId)}`);
    return response.data;
  }

  async getGatewayDatasources(gatewayId: string): Promise<any[]> {
    let response = await this.http.get(`/gateways/${safeSegment(gatewayId)}/datasources`);
    return response.data.value || [];
  }

  // ─── Apps ──────────────────────────────────────────────────────

  async listApps(): Promise<any[]> {
    let response = await this.http.get('/apps');
    return response.data.value || [];
  }

  async getApp(appId: string): Promise<any> {
    let response = await this.http.get(`/apps/${safeSegment(appId)}`);
    return response.data;
  }

  async getAppReports(appId: string): Promise<any[]> {
    let response = await this.http.get(`/apps/${safeSegment(appId)}/reports`);
    return response.data.value || [];
  }

  async getAppDashboards(appId: string): Promise<any[]> {
    let response = await this.http.get(`/apps/${safeSegment(appId)}/dashboards`);
    return response.data.value || [];
  }

  // ─── Capacities ────────────────────────────────────────────────

  async listCapacities(): Promise<any[]> {
    let response = await this.http.get('/capacities');
    return response.data.value || [];
  }

  async assignWorkspaceToCapacity(workspaceId: string, capacityId: string): Promise<void> {
    await this.http.post(`/groups/${safeSegment(workspaceId)}/AssignToCapacity`, {
      capacityId
    });
  }

  async unassignWorkspaceFromCapacity(workspaceId: string): Promise<void> {
    await this.http.post(`/groups/${safeSegment(workspaceId)}/AssignToCapacity`, {
      capacityId: '00000000-0000-0000-0000-000000000000'
    });
  }

  // ─── Admin ─────────────────────────────────────────────────────

  async adminGetGroups(top?: number, filter?: string): Promise<any> {
    let params: any = {};
    if (top) params.$top = top;
    if (filter) params.$filter = filter;
    let response = await this.http.get('/admin/groups', { params });
    return response.data;
  }

  async adminGetDatasets(): Promise<any[]> {
    let response = await this.http.get('/admin/datasets');
    return response.data.value || [];
  }

  async adminGetReports(): Promise<any[]> {
    let response = await this.http.get('/admin/reports');
    return response.data.value || [];
  }

  async adminGetDashboards(): Promise<any[]> {
    let response = await this.http.get('/admin/dashboards');
    return response.data.value || [];
  }

  async adminScanWorkspaces(workspaceIds: string[]): Promise<any> {
    let response = await this.http.post(
      '/admin/workspaces/getInfo',
      {
        workspaces: workspaceIds
      },
      {
        params: {
          lineageInfo: true,
          datasourceDetails: true,
          datasetSchema: false,
          datasetExpressions: false
        }
      }
    );
    return response.data;
  }

  async adminGetScanStatus(scanId: string): Promise<any> {
    let response = await this.http.get(`/admin/workspaces/scanStatus/${safeSegment(scanId)}`);
    return response.data;
  }

  async adminGetScanResult(scanId: string): Promise<any> {
    let response = await this.http.get(`/admin/workspaces/scanResult/${safeSegment(scanId)}`);
    return response.data;
  }
}
