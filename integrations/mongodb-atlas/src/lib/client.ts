import { createAxios } from 'slates';
import { buildDigestHeader, parseDigestChallenge } from './digest';
import { atlasApiError, atlasServiceError } from './errors';

let BASE_URL = 'https://cloud.mongodb.com/api/atlas/v2';
let ACCEPT_HEADER = 'application/vnd.atlas.2025-03-12+json';
let PROJECT_ACTIVITY_ACCEPT = 'application/vnd.atlas.2023-01-01+json';

// Keeps a tool value inside its own path segment.
let segment = (value: string) => {
  if (!value || value === '.' || value === '..') {
    throw atlasServiceError('IDs and names must not be empty, "." or "..".');
  }
  return encodeURIComponent(value);
};

export interface ClientConfig {
  token: string;
  authMethod: 'oauth' | 'digest';
  publicKey?: string;
  privateKey?: string;
}

export class Client {
  private axios: ReturnType<typeof createAxios>;
  private config: ClientConfig;

  constructor(config: ClientConfig) {
    this.config = config;
    this.axios = createAxios({
      baseURL: BASE_URL,
      // The signed Digest URI has %27 for apostrophes, so the request must send it too.
      paramsSerializer: {
        encode: value => encodeURIComponent(value).replace(/'/g, '%27')
      }
    });
  }

  private async request<T = any>(
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    path: string,
    data?: any,
    params?: Record<string, any>,
    accept = ACCEPT_HEADER
  ): Promise<T> {
    try {
      let headers: Record<string, string> = {
        Accept: accept
      };

      if (data && method !== 'GET' && method !== 'DELETE') {
        headers['Content-Type'] = 'application/json';
      }

      if (this.config.authMethod === 'oauth') {
        headers.Authorization = `Bearer ${this.config.token}`;
        let response = await this.axios.request<T>({
          method,
          url: path,
          data,
          params,
          headers
        });
        return response.data;
      }

      // Digest auth: first request without auth to get the challenge.
      let publicKey = this.config.publicKey;
      let privateKey = this.config.privateKey;
      if (!publicKey || !privateKey) {
        throw atlasServiceError(
          'MongoDB Atlas API key authentication requires publicKey and privateKey.'
        );
      }

      let request = {
        method,
        url: path,
        data,
        params,
        headers,
        // Digest is bound to this exact request target.
        maxRedirects: 0
      };
      let initialResponse = await this.axios.request<T>({
        ...request,
        validateStatus: status => status === 401 || (status >= 200 && status < 300)
      });

      if (initialResponse.status !== 401) {
        return initialResponse.data;
      }

      let wwwAuth = initialResponse.headers['www-authenticate'] as string | undefined;
      if (!wwwAuth) {
        throw atlasServiceError('Expected WWW-Authenticate header for digest auth.');
      }

      let challenge = parseDigestChallenge(wwwAuth);
      if (!challenge) {
        throw atlasServiceError('Failed to parse digest authentication challenge.');
      }

      // Include Axios's base path and its exact query encoding in the Digest URI.
      let target = new URL(this.axios.getUri(initialResponse.config));
      let digestHeader = buildDigestHeader(
        method,
        `${target.pathname}${target.search}`,
        publicKey,
        privateKey,
        challenge
      );

      let response = await this.axios.request<T>({
        ...request,
        headers: { ...headers, Authorization: digestHeader }
      });

      return response.data;
    } catch (error) {
      throw atlasApiError(error, `${method} ${path}`);
    }
  }

  // --- Organizations ---

  async listOrganizations(params?: { itemsPerPage?: number; pageNum?: number }): Promise<any> {
    return this.request('GET', '/orgs', undefined, params);
  }

  async getOrganization(orgId: string): Promise<any> {
    return this.request('GET', `/orgs/${segment(orgId)}`);
  }

  // --- Projects ---

  async listProjects(params?: { itemsPerPage?: number; pageNum?: number }): Promise<any> {
    return this.request('GET', '/groups', undefined, params);
  }

  async getProject(projectId: string): Promise<any> {
    return this.request('GET', `/groups/${segment(projectId)}`);
  }

  async createProject(data: {
    name: string;
    orgId: string;
    regionUsageRestrictions?: string;
  }): Promise<any> {
    return this.request('POST', '/groups', data);
  }

  async deleteProject(projectId: string): Promise<void> {
    await this.request('DELETE', `/groups/${segment(projectId)}`);
  }

  // --- Clusters ---

  async listClusters(
    projectId: string,
    params?: { itemsPerPage?: number; pageNum?: number }
  ): Promise<any> {
    return this.request('GET', `/groups/${segment(projectId)}/clusters`, undefined, params);
  }

  async getCluster(projectId: string, clusterName: string): Promise<any> {
    return this.request(
      'GET',
      `/groups/${segment(projectId)}/clusters/${segment(clusterName)}`
    );
  }

  async createCluster(projectId: string, data: any): Promise<any> {
    return this.request('POST', `/groups/${segment(projectId)}/clusters`, data);
  }

  async updateCluster(projectId: string, clusterName: string, data: any): Promise<any> {
    return this.request(
      'PATCH',
      `/groups/${segment(projectId)}/clusters/${segment(clusterName)}`,
      data
    );
  }

  async deleteCluster(projectId: string, clusterName: string): Promise<void> {
    await this.request(
      'DELETE',
      `/groups/${segment(projectId)}/clusters/${segment(clusterName)}`
    );
  }

  // --- Flex Clusters ---

  async listFlexClusters(projectId: string): Promise<any> {
    return this.request('GET', `/groups/${segment(projectId)}/flexClusters`);
  }

  async getFlexCluster(projectId: string, clusterName: string): Promise<any> {
    return this.request(
      'GET',
      `/groups/${segment(projectId)}/flexClusters/${segment(clusterName)}`
    );
  }

  async createFlexCluster(projectId: string, data: any): Promise<any> {
    return this.request('POST', `/groups/${segment(projectId)}/flexClusters`, data);
  }

  async updateFlexCluster(projectId: string, clusterName: string, data: any): Promise<any> {
    return this.request(
      'PATCH',
      `/groups/${segment(projectId)}/flexClusters/${segment(clusterName)}`,
      data
    );
  }

  async deleteFlexCluster(projectId: string, clusterName: string): Promise<void> {
    await this.request(
      'DELETE',
      `/groups/${segment(projectId)}/flexClusters/${segment(clusterName)}`
    );
  }

  // --- Database Users ---

  async listDatabaseUsers(
    projectId: string,
    params?: { itemsPerPage?: number; pageNum?: number }
  ): Promise<any> {
    return this.request(
      'GET',
      `/groups/${segment(projectId)}/databaseUsers`,
      undefined,
      params
    );
  }

  async getDatabaseUser(projectId: string, authDb: string, username: string): Promise<any> {
    return this.request(
      'GET',
      `/groups/${segment(projectId)}/databaseUsers/${segment(authDb)}/${segment(username)}`
    );
  }

  async createDatabaseUser(projectId: string, data: any): Promise<any> {
    return this.request('POST', `/groups/${segment(projectId)}/databaseUsers`, data);
  }

  async updateDatabaseUser(
    projectId: string,
    authDb: string,
    username: string,
    data: any
  ): Promise<any> {
    return this.request(
      'PATCH',
      `/groups/${segment(projectId)}/databaseUsers/${segment(authDb)}/${segment(username)}`,
      data
    );
  }

  async deleteDatabaseUser(
    projectId: string,
    authDb: string,
    username: string
  ): Promise<void> {
    await this.request(
      'DELETE',
      `/groups/${segment(projectId)}/databaseUsers/${segment(authDb)}/${segment(username)}`
    );
  }

  // --- IP Access List ---

  async listIpAccessList(
    projectId: string,
    params?: { itemsPerPage?: number; pageNum?: number }
  ): Promise<any> {
    return this.request('GET', `/groups/${segment(projectId)}/accessList`, undefined, params);
  }

  async addIpAccessListEntries(projectId: string, entries: any[]): Promise<any> {
    return this.request('POST', `/groups/${segment(projectId)}/accessList`, entries);
  }

  async deleteIpAccessListEntry(projectId: string, entryValue: string): Promise<void> {
    await this.request(
      'DELETE',
      `/groups/${segment(projectId)}/accessList/${segment(entryValue)}`
    );
  }

  // --- Network Peering ---

  async listNetworkPeering(
    projectId: string,
    params?: { providerName?: string }
  ): Promise<any> {
    return this.request('GET', `/groups/${segment(projectId)}/peers`, undefined, params);
  }

  async getNetworkPeering(projectId: string, peerId: string): Promise<any> {
    return this.request('GET', `/groups/${segment(projectId)}/peers/${segment(peerId)}`);
  }

  async createNetworkPeering(projectId: string, data: any): Promise<any> {
    return this.request('POST', `/groups/${segment(projectId)}/peers`, data);
  }

  async deleteNetworkPeering(projectId: string, peerId: string): Promise<void> {
    await this.request('DELETE', `/groups/${segment(projectId)}/peers/${segment(peerId)}`);
  }

  // --- Alerts ---

  async listAlertConfigurations(
    projectId: string,
    params?: { itemsPerPage?: number; pageNum?: number }
  ): Promise<any> {
    return this.request(
      'GET',
      `/groups/${segment(projectId)}/alertConfigs`,
      undefined,
      params
    );
  }

  async getAlertConfiguration(projectId: string, alertConfigId: string): Promise<any> {
    return this.request(
      'GET',
      `/groups/${segment(projectId)}/alertConfigs/${segment(alertConfigId)}`
    );
  }

  async createAlertConfiguration(projectId: string, data: any): Promise<any> {
    return this.request('POST', `/groups/${segment(projectId)}/alertConfigs`, data);
  }

  async updateAlertConfiguration(
    projectId: string,
    alertConfigId: string,
    data: any
  ): Promise<any> {
    return this.request(
      'PUT',
      `/groups/${segment(projectId)}/alertConfigs/${segment(alertConfigId)}`,
      data
    );
  }

  async deleteAlertConfiguration(projectId: string, alertConfigId: string): Promise<void> {
    await this.request(
      'DELETE',
      `/groups/${segment(projectId)}/alertConfigs/${segment(alertConfigId)}`
    );
  }

  async listAlerts(
    projectId: string,
    params?: { status?: string; itemsPerPage?: number; pageNum?: number }
  ): Promise<any> {
    return this.request('GET', `/groups/${segment(projectId)}/alerts`, undefined, params);
  }

  async getAlert(projectId: string, alertId: string): Promise<any> {
    return this.request('GET', `/groups/${segment(projectId)}/alerts/${segment(alertId)}`);
  }

  async acknowledgeAlert(
    projectId: string,
    alertId: string,
    data: {
      acknowledgedUntil: string;
      acknowledgementComment?: string;
    }
  ): Promise<any> {
    return this.request(
      'PATCH',
      `/groups/${segment(projectId)}/alerts/${segment(alertId)}`,
      data
    );
  }

  // --- Backups ---

  async listBackupSnapshots(
    projectId: string,
    clusterName: string,
    params?: { itemsPerPage?: number; pageNum?: number }
  ): Promise<any> {
    return this.request(
      'GET',
      `/groups/${segment(projectId)}/clusters/${segment(clusterName)}/backup/snapshots`,
      undefined,
      params
    );
  }

  async getBackupSnapshot(
    projectId: string,
    clusterName: string,
    snapshotId: string
  ): Promise<any> {
    return this.request(
      'GET',
      `/groups/${segment(projectId)}/clusters/${segment(clusterName)}/backup/snapshots/${segment(snapshotId)}`
    );
  }

  async createBackupSnapshot(
    projectId: string,
    clusterName: string,
    data: {
      description: string;
      retentionInDays: number;
    }
  ): Promise<any> {
    return this.request(
      'POST',
      `/groups/${segment(projectId)}/clusters/${segment(clusterName)}/backup/snapshots`,
      data
    );
  }

  async listBackupRestoreJobs(
    projectId: string,
    clusterName: string,
    params?: { itemsPerPage?: number; pageNum?: number }
  ): Promise<any> {
    return this.request(
      'GET',
      `/groups/${segment(projectId)}/clusters/${segment(clusterName)}/backup/restoreJobs`,
      undefined,
      params
    );
  }

  async createBackupRestoreJob(
    projectId: string,
    clusterName: string,
    data: any
  ): Promise<any> {
    return this.request(
      'POST',
      `/groups/${segment(projectId)}/clusters/${segment(clusterName)}/backup/restoreJobs`,
      data
    );
  }

  async getBackupSchedule(projectId: string, clusterName: string): Promise<any> {
    return this.request(
      'GET',
      `/groups/${segment(projectId)}/clusters/${segment(clusterName)}/backup/schedule`
    );
  }

  async updateBackupSchedule(projectId: string, clusterName: string, data: any): Promise<any> {
    return this.request(
      'PATCH',
      `/groups/${segment(projectId)}/clusters/${segment(clusterName)}/backup/schedule`,
      data
    );
  }

  // --- Atlas Search ---

  async listSearchIndexes(
    projectId: string,
    clusterName: string,
    databaseName: string,
    collectionName: string
  ): Promise<any> {
    return this.request(
      'GET',
      `/groups/${segment(projectId)}/clusters/${segment(clusterName)}/search/indexes/${segment(databaseName)}/${segment(collectionName)}`
    );
  }

  async getSearchIndex(projectId: string, clusterName: string, indexId: string): Promise<any> {
    return this.request(
      'GET',
      `/groups/${segment(projectId)}/clusters/${segment(clusterName)}/search/indexes/${segment(indexId)}`
    );
  }

  async createSearchIndex(projectId: string, clusterName: string, data: any): Promise<any> {
    return this.request(
      'POST',
      `/groups/${segment(projectId)}/clusters/${segment(clusterName)}/search/indexes`,
      data
    );
  }

  async updateSearchIndex(
    projectId: string,
    clusterName: string,
    indexId: string,
    data: any
  ): Promise<any> {
    return this.request(
      'PATCH',
      `/groups/${segment(projectId)}/clusters/${segment(clusterName)}/search/indexes/${segment(indexId)}`,
      data
    );
  }

  async deleteSearchIndex(
    projectId: string,
    clusterName: string,
    indexId: string
  ): Promise<void> {
    await this.request(
      'DELETE',
      `/groups/${segment(projectId)}/clusters/${segment(clusterName)}/search/indexes/${segment(indexId)}`
    );
  }

  // --- Metrics ---

  async getClusterProcesses(
    projectId: string,
    params?: { itemsPerPage?: number; pageNum?: number }
  ): Promise<any> {
    return this.request('GET', `/groups/${segment(projectId)}/processes`, undefined, params);
  }

  async getProcessMeasurements(
    projectId: string,
    processId: string,
    params: {
      granularity: string;
      period?: string;
      start?: string;
      end?: string;
      m?: string[];
    }
  ): Promise<any> {
    let queryParams: Record<string, any> = {
      granularity: params.granularity
    };
    if (params.period) queryParams.period = params.period;
    if (params.start) queryParams.start = params.start;
    if (params.end) queryParams.end = params.end;
    if (params.m && params.m.length > 0) {
      queryParams.m = params.m.join(',');
    }
    return this.request(
      'GET',
      `/groups/${segment(projectId)}/processes/${segment(processId)}/measurements`,
      undefined,
      queryParams
    );
  }

  async getDiskMeasurements(
    projectId: string,
    processId: string,
    partitionName: string,
    params: {
      granularity: string;
      period?: string;
      start?: string;
      end?: string;
      m?: string[];
    }
  ): Promise<any> {
    let queryParams: Record<string, any> = {
      granularity: params.granularity
    };
    if (params.period) queryParams.period = params.period;
    if (params.start) queryParams.start = params.start;
    if (params.end) queryParams.end = params.end;
    if (params.m && params.m.length > 0) {
      queryParams.m = params.m.join(',');
    }
    return this.request(
      'GET',
      `/groups/${segment(projectId)}/processes/${segment(processId)}/disks/${segment(partitionName)}/measurements`,
      undefined,
      queryParams
    );
  }

  // --- Third-Party Integrations ---

  async listIntegrations(projectId: string): Promise<any> {
    return this.request('GET', `/groups/${segment(projectId)}/integrations`);
  }

  async getIntegration(projectId: string, integrationType: string): Promise<any> {
    return this.request(
      'GET',
      `/groups/${segment(projectId)}/integrations/${segment(integrationType)}`
    );
  }

  async configureIntegration(
    projectId: string,
    integrationType: string,
    data: any
  ): Promise<any> {
    return this.request(
      'POST',
      `/groups/${segment(projectId)}/integrations/${segment(integrationType)}`,
      data
    );
  }

  async deleteIntegration(projectId: string, integrationType: string): Promise<void> {
    await this.request(
      'DELETE',
      `/groups/${segment(projectId)}/integrations/${segment(integrationType)}`
    );
  }

  // --- Performance Advisor ---

  async listSuggestedIndexes(
    projectId: string,
    processId: string,
    params?: {
      namespaces?: string;
      duration?: number;
      since?: number;
      nIndexes?: number;
      nExamples?: number;
    }
  ): Promise<any> {
    return this.request(
      'GET',
      `/groups/${segment(projectId)}/processes/${segment(processId)}/performanceAdvisor/suggestedIndexes`,
      undefined,
      params
    );
  }

  async listSlowQueries(
    projectId: string,
    processId: string,
    params?: {
      namespaces?: string;
      duration?: number;
      since?: number;
      nLogs?: number;
    }
  ): Promise<any> {
    return this.request(
      'GET',
      `/groups/${segment(projectId)}/processes/${segment(processId)}/performanceAdvisor/slowQueryLogs`,
      undefined,
      params
    );
  }

  // --- Online Archive ---

  async listOnlineArchives(projectId: string, clusterName: string): Promise<any> {
    return this.request(
      'GET',
      `/groups/${segment(projectId)}/clusters/${segment(clusterName)}/onlineArchives`
    );
  }

  async getOnlineArchive(
    projectId: string,
    clusterName: string,
    archiveId: string
  ): Promise<any> {
    return this.request(
      'GET',
      `/groups/${segment(projectId)}/clusters/${segment(clusterName)}/onlineArchives/${segment(archiveId)}`
    );
  }

  async createOnlineArchive(projectId: string, clusterName: string, data: any): Promise<any> {
    return this.request(
      'POST',
      `/groups/${segment(projectId)}/clusters/${segment(clusterName)}/onlineArchives`,
      data
    );
  }

  async updateOnlineArchive(
    projectId: string,
    clusterName: string,
    archiveId: string,
    data: any
  ): Promise<any> {
    return this.request(
      'PATCH',
      `/groups/${segment(projectId)}/clusters/${segment(clusterName)}/onlineArchives/${segment(archiveId)}`,
      data
    );
  }

  async deleteOnlineArchive(
    projectId: string,
    clusterName: string,
    archiveId: string
  ): Promise<void> {
    await this.request(
      'DELETE',
      `/groups/${segment(projectId)}/clusters/${segment(clusterName)}/onlineArchives/${segment(archiveId)}`
    );
  }

  // --- Events ---

  async listProjectEvents(
    projectId: string,
    params?: {
      eventType?: string[];
      minDate?: string;
      maxDate?: string;
      itemsPerPage?: number;
      pageNum?: number;
    }
  ): Promise<any> {
    let queryParams: Record<string, any> = {};
    if (params?.itemsPerPage) queryParams.itemsPerPage = params.itemsPerPage;
    if (params?.pageNum) queryParams.pageNum = params.pageNum;
    if (params?.minDate) queryParams.minDate = params.minDate;
    if (params?.maxDate) queryParams.maxDate = params.maxDate;
    if (params?.eventType && params.eventType.length > 0) {
      queryParams.eventType = params.eventType.join(',');
    }
    return this.request(
      'GET',
      `/groups/${segment(projectId)}/events`,
      undefined,
      queryParams,
      PROJECT_ACTIVITY_ACCEPT
    );
  }

  async listOrganizationEvents(
    orgId: string,
    params?: {
      eventType?: string[];
      minDate?: string;
      maxDate?: string;
      itemsPerPage?: number;
      pageNum?: number;
    }
  ): Promise<any> {
    let queryParams: Record<string, any> = {};
    if (params?.itemsPerPage) queryParams.itemsPerPage = params.itemsPerPage;
    if (params?.pageNum) queryParams.pageNum = params.pageNum;
    if (params?.minDate) queryParams.minDate = params.minDate;
    if (params?.maxDate) queryParams.maxDate = params.maxDate;
    if (params?.eventType && params.eventType.length > 0) {
      queryParams.eventType = params.eventType.join(',');
    }
    return this.request('GET', `/orgs/${segment(orgId)}/events`, undefined, queryParams);
  }

  // --- Access Logs ---

  async listAccessLogs(
    projectId: string,
    clusterName: string,
    params?: {
      start?: string;
      end?: string;
      nLogs?: number;
      authResult?: boolean;
      ipAddress?: string;
    }
  ): Promise<any> {
    return this.request(
      'GET',
      `/groups/${segment(projectId)}/dbAccessHistory/clusters/${segment(clusterName)}`,
      undefined,
      params
    );
  }

  // --- Maintenance Windows ---

  async getMaintenanceWindow(projectId: string): Promise<any> {
    return this.request('GET', `/groups/${segment(projectId)}/maintenanceWindow`);
  }

  async updateMaintenanceWindow(
    projectId: string,
    data: {
      dayOfWeek: number;
      hourOfDay: number;
      autoDeferOnceEnabled?: boolean;
    }
  ): Promise<any> {
    return this.request('PATCH', `/groups/${segment(projectId)}/maintenanceWindow`, data);
  }

  async deferMaintenanceWindow(projectId: string): Promise<void> {
    await this.request('POST', `/groups/${segment(projectId)}/maintenanceWindow/defer`);
  }

  async resetMaintenanceWindow(projectId: string): Promise<void> {
    await this.request('DELETE', `/groups/${segment(projectId)}/maintenanceWindow`);
  }
}
