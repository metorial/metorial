import { createAxios } from 'slates';
import { buildDigestHeader, parseDigestChallenge } from './digest';
import { mongodbApiError, mongodbServiceError } from './errors';

let ATLAS_API_VERSION = '2025-03-12';
let ACCEPT_HEADER = `application/vnd.atlas.${ATLAS_API_VERSION}+json`;
let PROJECT_ACTIVITY_ACCEPT = 'application/vnd.atlas.2023-01-01+json';
let ATLAS_API_PREFIX = '/api/atlas/v2';
let BASE_URL = 'https://cloud.mongodb.com';

type AtlasAuthConfig = {
  token: string;
  authMethod: string;
  publicKey?: string;
  privateKey?: string;
};

// Keeps a tool value inside its own path segment.
let segment = (value: string) => {
  if (!value || value === '.' || value === '..') {
    throw mongodbServiceError('IDs and names must not be empty, "." or "..".');
  }
  return encodeURIComponent(value);
};

let appendParam = (params: URLSearchParams, key: string, value: unknown) => {
  if (value === undefined || value === null) return;

  if (Array.isArray(value)) {
    for (let item of value) appendParam(params, key, item);
    return;
  }

  params.append(key, String(value));
};

let normalizeAtlasUrl = (url: string) => {
  if (/^https?:\/\//i.test(url)) return url;
  let path = url.startsWith('/') ? url : `/${url}`;
  return path.startsWith(ATLAS_API_PREFIX) ? path : `${ATLAS_API_PREFIX}${path}`;
};

let appendParamsToUrl = (url: string, params?: Record<string, unknown>) => {
  if (!params) return url;

  let [rawPath, query = ''] = url.split('?');
  let path = rawPath ?? '';
  let searchParams = new URLSearchParams(query);

  for (let [key, value] of Object.entries(params)) {
    appendParam(searchParams, key, value);
  }

  let queryString = searchParams.toString();
  return queryString ? `${path}?${queryString}` : path;
};

export class AtlasClient {
  private axios;
  private authConfig: AtlasAuthConfig;

  constructor(authConfig: AtlasAuthConfig) {
    this.authConfig = authConfig;

    this.axios = createAxios({
      baseURL: BASE_URL
    });

    this.axios.interceptors.request.use(config => {
      let url = normalizeAtlasUrl(String(config.url || ''));
      url = appendParamsToUrl(url, config.params);

      config.url = url;
      config.params = undefined;
      config.headers.set(
        'Accept',
        config.headers.get('Accept') === PROJECT_ACTIVITY_ACCEPT
          ? PROJECT_ACTIVITY_ACCEPT
          : ACCEPT_HEADER
      );
      config.headers.set('Content-Type', 'application/json');

      if (this.authConfig.authMethod === 'oauth') {
        config.headers.set('Authorization', `Bearer ${this.authConfig.token}`);
      } else if (this.authConfig.authMethod === 'digest') {
        // Digest is bound to this exact request target.
        config.maxRedirects = 0;
        if (!config.headers.has('Authorization')) {
          // Keep the handshake 401 available before the SDK maps Axios failures.
          let validateStatus = config.validateStatus;
          config.validateStatus = status =>
            status === 401 || (validateStatus?.(status) ?? (status >= 200 && status < 300));
        }
      }

      return config;
    });

    this.axios.interceptors.response.use(
      async response => {
        if (this.authConfig.authMethod === 'digest' && response.status === 401) {
          try {
            let publicKey = this.authConfig.publicKey;
            let privateKey = this.authConfig.privateKey;

            if (!publicKey || !privateKey) {
              throw mongodbServiceError(
                'MongoDB Atlas API key authentication requires publicKey and privateKey.'
              );
            }

            let challenge = parseDigestChallenge(
              String(response.headers['www-authenticate'] || '')
            );

            if (!challenge) {
              throw mongodbServiceError(
                'MongoDB Atlas did not return a usable digest authentication challenge.'
              );
            }

            let { config } = response;
            let target = new URL(this.axios.getUri(config));
            config.headers.set(
              'Authorization',
              buildDigestHeader({
                method: String(config.method || 'GET').toUpperCase(),
                uri: `${target.pathname}${target.search}`,
                username: publicKey,
                password: privateKey,
                challenge
              })
            );

            return await this.axios.request({
              ...config,
              validateStatus: this.axios.defaults.validateStatus
            });
          } catch (digestError) {
            throw mongodbApiError(digestError, 'digest authentication');
          }
        }

        return response;
      },
      error => {
        let config = error?.config;
        throw mongodbApiError(
          error,
          `${String(config?.method || 'request').toUpperCase()} ${String(config?.url || '')}`
        );
      }
    );
  }

  // ==================== Organizations ====================

  async listOrganizations(params?: { itemsPerPage?: number; pageNum?: number }) {
    let response = await this.axios.get('/orgs', { params });
    return response.data;
  }

  async getOrganization(orgId: string) {
    let response = await this.axios.get(`/orgs/${segment(orgId)}`);
    return response.data;
  }

  // ==================== Projects (Groups) ====================

  async listProjects(params?: { itemsPerPage?: number; pageNum?: number }) {
    let response = await this.axios.get('/groups', { params });
    return response.data;
  }

  async listOrganizationProjects(
    orgId: string,
    params?: { itemsPerPage?: number; pageNum?: number }
  ) {
    let response = await this.axios.get(`/orgs/${segment(orgId)}/groups`, { params });
    return response.data;
  }

  async getProject(projectId: string) {
    let response = await this.axios.get(`/groups/${segment(projectId)}`);
    return response.data;
  }

  async createProject(data: {
    name: string;
    orgId: string;
    regionUsageRestrictions?: string;
  }) {
    let response = await this.axios.post('/groups', data);
    return response.data;
  }

  async deleteProject(projectId: string) {
    let response = await this.axios.delete(`/groups/${segment(projectId)}`);
    return response.data;
  }

  // ==================== Clusters ====================

  async listClusters(projectId: string, params?: { itemsPerPage?: number; pageNum?: number }) {
    let response = await this.axios.get(`/groups/${segment(projectId)}/clusters`, { params });
    return response.data;
  }

  async getCluster(projectId: string, clusterName: string) {
    let response = await this.axios.get(
      `/groups/${segment(projectId)}/clusters/${segment(clusterName)}`
    );
    return response.data;
  }

  async createCluster(projectId: string, data: Record<string, any>) {
    let response = await this.axios.post(`/groups/${segment(projectId)}/clusters`, data);
    return response.data;
  }

  async updateCluster(projectId: string, clusterName: string, data: Record<string, any>) {
    let response = await this.axios.patch(
      `/groups/${segment(projectId)}/clusters/${segment(clusterName)}`,
      data
    );
    return response.data;
  }

  async deleteCluster(projectId: string, clusterName: string) {
    let response = await this.axios.delete(
      `/groups/${segment(projectId)}/clusters/${segment(clusterName)}`
    );
    return response.data;
  }

  // ==================== Flex Clusters ====================

  async listFlexClusters(projectId: string) {
    let response = await this.axios.get(`/groups/${segment(projectId)}/flexClusters`);
    return response.data;
  }

  async getFlexCluster(projectId: string, clusterName: string) {
    let response = await this.axios.get(
      `/groups/${segment(projectId)}/flexClusters/${segment(clusterName)}`
    );
    return response.data;
  }

  // ==================== Database Users ====================

  async listDatabaseUsers(
    projectId: string,
    params?: { itemsPerPage?: number; pageNum?: number }
  ) {
    let response = await this.axios.get(`/groups/${segment(projectId)}/databaseUsers`, {
      params
    });
    return response.data;
  }

  async getDatabaseUser(projectId: string, authDb: string, username: string) {
    let response = await this.axios.get(
      `/groups/${segment(projectId)}/databaseUsers/${segment(authDb)}/${segment(username)}`
    );
    return response.data;
  }

  async createDatabaseUser(
    projectId: string,
    data: {
      databaseName: string;
      username: string;
      password?: string;
      roles: Array<{ databaseName: string; roleName: string; collectionName?: string }>;
      scopes?: Array<{ name: string; type: string }>;
      awsIAMType?: string;
      x509Type?: string;
      ldapAuthType?: string;
      deleteAfterDate?: string;
    }
  ) {
    let response = await this.axios.post(`/groups/${segment(projectId)}/databaseUsers`, data);
    return response.data;
  }

  async updateDatabaseUser(
    projectId: string,
    authDb: string,
    username: string,
    data: Record<string, any>
  ) {
    let response = await this.axios.patch(
      `/groups/${segment(projectId)}/databaseUsers/${segment(authDb)}/${segment(username)}`,
      data
    );
    return response.data;
  }

  async deleteDatabaseUser(projectId: string, authDb: string, username: string) {
    let response = await this.axios.delete(
      `/groups/${segment(projectId)}/databaseUsers/${segment(authDb)}/${segment(username)}`
    );
    return response.data;
  }

  // ==================== IP Access List ====================

  async listIpAccessList(
    projectId: string,
    params?: { itemsPerPage?: number; pageNum?: number }
  ) {
    let response = await this.axios.get(`/groups/${segment(projectId)}/accessList`, {
      params
    });
    return response.data;
  }

  async getIpAccessListEntry(projectId: string, entryValue: string) {
    let response = await this.axios.get(
      `/groups/${segment(projectId)}/accessList/${segment(entryValue)}`
    );
    return response.data;
  }

  async addIpAccessListEntries(
    projectId: string,
    entries: Array<{
      ipAddress?: string;
      cidrBlock?: string;
      awsSecurityGroup?: string;
      comment?: string;
      deleteAfterDate?: string;
    }>
  ) {
    let response = await this.axios.post(`/groups/${segment(projectId)}/accessList`, entries);
    return response.data;
  }

  async deleteIpAccessListEntry(projectId: string, entryValue: string) {
    let response = await this.axios.delete(
      `/groups/${segment(projectId)}/accessList/${segment(entryValue)}`
    );
    return response.data;
  }

  // ==================== Alerts ====================

  async listAlerts(
    projectId: string,
    params?: { status?: string; itemsPerPage?: number; pageNum?: number }
  ) {
    let response = await this.axios.get(`/groups/${segment(projectId)}/alerts`, { params });
    return response.data;
  }

  async getAlert(projectId: string, alertId: string) {
    let response = await this.axios.get(
      `/groups/${segment(projectId)}/alerts/${segment(alertId)}`
    );
    return response.data;
  }

  async acknowledgeAlert(
    projectId: string,
    alertId: string,
    data: {
      acknowledgedUntil: string;
      acknowledgementComment?: string;
    }
  ) {
    let response = await this.axios.patch(
      `/groups/${segment(projectId)}/alerts/${segment(alertId)}`,
      data
    );
    return response.data;
  }

  // ==================== Alert Configurations ====================

  async listAlertConfigurations(
    projectId: string,
    params?: { itemsPerPage?: number; pageNum?: number }
  ) {
    let response = await this.axios.get(`/groups/${segment(projectId)}/alertConfigs`, {
      params
    });
    return response.data;
  }

  async getAlertConfiguration(projectId: string, alertConfigId: string) {
    let response = await this.axios.get(
      `/groups/${segment(projectId)}/alertConfigs/${segment(alertConfigId)}`
    );
    return response.data;
  }

  async createAlertConfiguration(projectId: string, data: Record<string, any>) {
    let response = await this.axios.post(`/groups/${segment(projectId)}/alertConfigs`, data);
    return response.data;
  }

  async updateAlertConfiguration(
    projectId: string,
    alertConfigId: string,
    data: Record<string, any>
  ) {
    let response = await this.axios.put(
      `/groups/${segment(projectId)}/alertConfigs/${segment(alertConfigId)}`,
      data
    );
    return response.data;
  }

  async deleteAlertConfiguration(projectId: string, alertConfigId: string) {
    let response = await this.axios.delete(
      `/groups/${segment(projectId)}/alertConfigs/${segment(alertConfigId)}`
    );
    return response.data;
  }

  // ==================== Cloud Backups ====================

  async listBackupSnapshots(
    projectId: string,
    clusterName: string,
    params?: { itemsPerPage?: number; pageNum?: number }
  ) {
    let response = await this.axios.get(
      `/groups/${segment(projectId)}/clusters/${segment(clusterName)}/backup/snapshots`,
      { params }
    );
    return response.data;
  }

  async getBackupSnapshot(projectId: string, clusterName: string, snapshotId: string) {
    let response = await this.axios.get(
      `/groups/${segment(projectId)}/clusters/${segment(clusterName)}/backup/snapshots/${segment(snapshotId)}`
    );
    return response.data;
  }

  async createOnDemandSnapshot(
    projectId: string,
    clusterName: string,
    data: {
      description?: string;
      retentionInDays?: number;
    }
  ) {
    let response = await this.axios.post(
      `/groups/${segment(projectId)}/clusters/${segment(clusterName)}/backup/snapshots`,
      data
    );
    return response.data;
  }

  async listBackupRestoreJobs(
    projectId: string,
    clusterName: string,
    params?: { itemsPerPage?: number; pageNum?: number }
  ) {
    let response = await this.axios.get(
      `/groups/${segment(projectId)}/clusters/${segment(clusterName)}/backup/restoreJobs`,
      { params }
    );
    return response.data;
  }

  async createRestoreJob(
    projectId: string,
    clusterName: string,
    data: {
      deliveryType: string;
      snapshotId?: string;
      targetClusterName?: string;
      targetGroupId?: string;
      pointInTimeUTCSeconds?: number;
      oplogTs?: number;
      oplogInc?: number;
    }
  ) {
    let response = await this.axios.post(
      `/groups/${segment(projectId)}/clusters/${segment(clusterName)}/backup/restoreJobs`,
      data
    );
    return response.data;
  }

  async getBackupSchedule(projectId: string, clusterName: string) {
    let response = await this.axios.get(
      `/groups/${segment(projectId)}/clusters/${segment(clusterName)}/backup/schedule`
    );
    return response.data;
  }

  async updateBackupSchedule(
    projectId: string,
    clusterName: string,
    data: Record<string, any>
  ) {
    let response = await this.axios.patch(
      `/groups/${segment(projectId)}/clusters/${segment(clusterName)}/backup/schedule`,
      data
    );
    return response.data;
  }

  // ==================== Events / Activity Feed ====================

  async listProjectEvents(
    projectId: string,
    params?: {
      eventType?: string[];
      minDate?: string;
      maxDate?: string;
      itemsPerPage?: number;
      pageNum?: number;
    },
    boundedActivityRead = false
  ) {
    let response = await this.axios.get(`/groups/${segment(projectId)}/events`, {
      params,
      ...(boundedActivityRead && {
        headers: { Accept: PROJECT_ACTIVITY_ACCEPT },
        maxContentLength: 2 * 1024 * 1024,
        timeout: 7500
      })
    });
    return response.data;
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
  ) {
    let response = await this.axios.get(`/orgs/${segment(orgId)}/events`, { params });
    return response.data;
  }

  async getProjectEvent(projectId: string, eventId: string) {
    let response = await this.axios.get(
      `/groups/${segment(projectId)}/events/${segment(eventId)}`
    );
    return response.data;
  }

  // ==================== Third-Party Integrations ====================

  async listThirdPartyIntegrations(projectId: string) {
    let response = await this.axios.get(`/groups/${segment(projectId)}/integrations`);
    return response.data;
  }

  async getThirdPartyIntegration(projectId: string, integrationType: string) {
    let response = await this.axios.get(
      `/groups/${segment(projectId)}/integrations/${segment(integrationType)}`
    );
    return response.data;
  }

  async configureWebhookIntegration(
    projectId: string,
    data: {
      url: string;
      secret?: string;
    }
  ) {
    let response = await this.axios.post(
      `/groups/${segment(projectId)}/integrations/WEBHOOK`,
      {
        type: 'WEBHOOK',
        ...data
      }
    );
    return response.data;
  }

  async deleteThirdPartyIntegration(projectId: string, integrationType: string) {
    let response = await this.axios.delete(
      `/groups/${segment(projectId)}/integrations/${segment(integrationType)}`
    );
    return response.data;
  }

  // ==================== Network Peering ====================

  async listNetworkPeeringConnections(
    projectId: string,
    params?: { providerName?: string; itemsPerPage?: number; pageNum?: number }
  ) {
    let response = await this.axios.get(`/groups/${segment(projectId)}/peers`, { params });
    return response.data;
  }

  async getNetworkPeeringConnection(projectId: string, peerId: string) {
    let response = await this.axios.get(
      `/groups/${segment(projectId)}/peers/${segment(peerId)}`
    );
    return response.data;
  }

  // ==================== Private Endpoints ====================

  async listPrivateEndpoints(projectId: string, cloudProvider: string) {
    let response = await this.axios.get(
      `/groups/${segment(projectId)}/privateEndpoint/${segment(cloudProvider)}/endpointService`
    );
    return response.data;
  }

  // ==================== Atlas Search ====================

  async listSearchIndexes(
    projectId: string,
    clusterName: string,
    dbName: string,
    collectionName: string
  ) {
    let response = await this.axios.get(
      `/groups/${segment(projectId)}/clusters/${segment(clusterName)}/search/indexes/${segment(dbName)}/${segment(collectionName)}`
    );
    return response.data;
  }

  async getSearchIndex(projectId: string, clusterName: string, indexId: string) {
    let response = await this.axios.get(
      `/groups/${segment(projectId)}/clusters/${segment(clusterName)}/search/indexes/${segment(indexId)}`
    );
    return response.data;
  }

  async createSearchIndex(
    projectId: string,
    clusterName: string,
    data: {
      collectionName: string;
      database: string;
      name: string;
      type?: string;
      definition?: Record<string, any>;
    }
  ) {
    let response = await this.axios.post(
      `/groups/${segment(projectId)}/clusters/${segment(clusterName)}/search/indexes`,
      data
    );
    return response.data;
  }

  async updateSearchIndex(
    projectId: string,
    clusterName: string,
    indexId: string,
    data: Record<string, any>
  ) {
    let response = await this.axios.patch(
      `/groups/${segment(projectId)}/clusters/${segment(clusterName)}/search/indexes/${segment(indexId)}`,
      data
    );
    return response.data;
  }

  async deleteSearchIndex(projectId: string, clusterName: string, indexId: string) {
    let response = await this.axios.delete(
      `/groups/${segment(projectId)}/clusters/${segment(clusterName)}/search/indexes/${segment(indexId)}`
    );
    return response.data;
  }

  // ==================== Custom Database Roles ====================

  async listCustomDatabaseRoles(projectId: string) {
    let response = await this.axios.get(`/groups/${segment(projectId)}/customDBRoles/roles`);
    return response.data;
  }

  async getCustomDatabaseRole(projectId: string, roleName: string) {
    let response = await this.axios.get(
      `/groups/${segment(projectId)}/customDBRoles/roles/${segment(roleName)}`
    );
    return response.data;
  }

  async createCustomDatabaseRole(
    projectId: string,
    data: {
      roleName: string;
      actions?: Array<{
        action: string;
        resources: Array<{ collection?: string; db?: string }>;
      }>;
      inheritedRoles?: Array<{ db: string; role: string }>;
    }
  ) {
    let response = await this.axios.post(
      `/groups/${segment(projectId)}/customDBRoles/roles`,
      data
    );
    return response.data;
  }

  async deleteCustomDatabaseRole(projectId: string, roleName: string) {
    let response = await this.axios.delete(
      `/groups/${segment(projectId)}/customDBRoles/roles/${segment(roleName)}`
    );
    return response.data;
  }

  // ==================== Monitoring ====================

  async listProcesses(
    projectId: string,
    params?: { itemsPerPage?: number; pageNum?: number }
  ) {
    let response = await this.axios.get(`/groups/${segment(projectId)}/processes`, { params });
    return response.data;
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
  ) {
    let response = await this.axios.get(
      `/groups/${segment(projectId)}/processes/${segment(processId)}/measurements`,
      { params }
    );
    return response.data;
  }

  async getProcessDiskMeasurements(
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
  ) {
    let response = await this.axios.get(
      `/groups/${segment(projectId)}/processes/${segment(processId)}/disks/${segment(partitionName)}/measurements`,
      { params }
    );
    return response.data;
  }

  async getProcessDatabases(
    projectId: string,
    processId: string,
    params?: { itemsPerPage?: number; pageNum?: number }
  ) {
    let response = await this.axios.get(
      `/groups/${segment(projectId)}/processes/${segment(processId)}/databases`,
      { params }
    );
    return response.data;
  }

  // ==================== Maintenance Windows ====================

  async getMaintenanceWindow(projectId: string) {
    let response = await this.axios.get(`/groups/${segment(projectId)}/maintenanceWindow`);
    return response.data;
  }

  async updateMaintenanceWindow(
    projectId: string,
    data: {
      dayOfWeek: number;
      hourOfDay: number;
      autoDeferOnceEnabled?: boolean;
    }
  ) {
    let response = await this.axios.patch(
      `/groups/${segment(projectId)}/maintenanceWindow`,
      data
    );
    return response.data;
  }

  // ==================== Encryption at Rest ====================

  async getEncryptionAtRest(projectId: string) {
    let response = await this.axios.get(`/groups/${segment(projectId)}/encryptionAtRest`);
    return response.data;
  }

  // ==================== Invoices ====================

  async listOrganizationInvoices(
    orgId: string,
    params?: { itemsPerPage?: number; pageNum?: number }
  ) {
    let response = await this.axios.get(`/orgs/${segment(orgId)}/invoices`, { params });
    return response.data;
  }

  async getOrganizationInvoice(orgId: string, invoiceId: string) {
    let response = await this.axios.get(
      `/orgs/${segment(orgId)}/invoices/${segment(invoiceId)}`
    );
    return response.data;
  }

  async getPendingInvoice(orgId: string) {
    let response = await this.axios.get(`/orgs/${segment(orgId)}/invoices/pending`);
    return response.data;
  }
}
