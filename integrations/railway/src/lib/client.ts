import { createAxios } from 'slates';
import { railwayApiError, railwayServiceError } from './errors';

let httpClient = createAxios({
  baseURL: 'https://backboard.railway.com/graphql/v2'
});

export type RailwayTokenHeader = 'authorization' | 'project-access-token';

export type LogQueryInput = {
  limit?: number;
  filter?: string;
  startDate?: string;
  endDate?: string;
};

export class Client {
  private token: string;
  private tokenHeader: RailwayTokenHeader;

  constructor(config: { token: string; tokenHeader?: RailwayTokenHeader }) {
    this.token = config.token;
    this.tokenHeader = config.tokenHeader ?? 'authorization';
  }

  private authHeaders() {
    if (this.tokenHeader === 'project-access-token') {
      return {
        'Project-Access-Token': this.token
      };
    }

    return {
      Authorization: `Bearer ${this.token}`
    };
  }

  private async graphql<T = any>(query: string, variables?: Record<string, any>): Promise<T> {
    let response: any;

    try {
      response = await httpClient.post(
        '',
        {
          query,
          variables
        },
        {
          headers: {
            ...this.authHeaders(),
            'Content-Type': 'application/json'
          }
        }
      );
    } catch (error) {
      throw railwayApiError(error, 'GraphQL request');
    }

    if (response.data.errors && response.data.errors.length > 0) {
      let errorMessage = response.data.errors.map((e: any) => e.message).join(', ');
      let error = railwayServiceError(`Railway API GraphQL request failed: ${errorMessage}`);
      error.data.reason = 'railway_graphql_error';
      throw error;
    }

    return response.data.data as T;
  }

  // ─── User ───

  get usesProjectToken() {
    return this.tokenHeader === 'project-access-token';
  }

  async getMe(): Promise<any> {
    let data = await this.graphql<{ me: any }>(
      `query { me { id name email username avatar workspaces { id name } } }`
    );
    return data.me;
  }

  async getApiTokenWorkspaces(): Promise<{ id: string; name: string }[]> {
    let data = await this.graphql<{
      apiToken: { workspaces: { id: string; name: string }[] };
    }>(`query { apiToken { workspaces { id name } } }`);
    return data.apiToken.workspaces;
  }

  async getProjectToken(): Promise<any> {
    let data = await this.graphql<{ projectToken: any }>(
      `query { projectToken { id name projectId environmentId project { name workspaceId } environment { name } } }`
    );
    return data.projectToken;
  }

  // ─── Projects ───

  async listProjects(input: {
    workspaceId?: string;
    first?: number;
    after?: string;
  }): Promise<{
    projects: any[];
    nextCursor: string | null;
  }> {
    let data = await this.graphql<{
      projects: {
        edges: { node: any }[];
        pageInfo: { hasNextPage: boolean; endCursor: string | null };
      };
    }>(
      `
      query($workspaceId: String, $first: Int, $after: String) {
        projects(workspaceId: $workspaceId, first: $first, after: $after) {
          edges { node { id name description workspaceId createdAt updatedAt } }
          pageInfo { hasNextPage endCursor }
        }
      }
    `,
      input
    );
    return {
      projects: data.projects.edges.map(e => e.node),
      nextCursor: data.projects.pageInfo.hasNextPage ? data.projects.pageInfo.endCursor : null
    };
  }

  async getProject(projectId: string): Promise<any> {
    let data = await this.graphql<{ project: any }>(
      `
      query($id: String!) {
        project(id: $id) {
          id name description workspaceId createdAt updatedAt
          services { edges { node { id name icon createdAt projectId } } }
          environments { edges { node { id name createdAt } } }
        }
      }
    `,
      { id: projectId }
    );
    return {
      ...data.project,
      services: data.project.services.edges.map((e: any) => e.node),
      environments: data.project.environments.edges.map((e: any) => e.node)
    };
  }

  async createProject(input: {
    name: string;
    description?: string;
    workspaceId?: string;
  }): Promise<any> {
    let data = await this.graphql<{ projectCreate: any }>(
      `
      mutation($input: ProjectCreateInput!) {
        projectCreate(input: $input) { id name description createdAt }
      }
    `,
      { input }
    );
    return data.projectCreate;
  }

  async updateProject(
    projectId: string,
    input: { name?: string; description?: string; isPublic?: boolean; prDeploys?: boolean }
  ): Promise<any> {
    let data = await this.graphql<{ projectUpdate: any }>(
      `
      mutation($id: String!, $input: ProjectUpdateInput!) {
        projectUpdate(id: $id, input: $input) { id name description }
      }
    `,
      { id: projectId, input }
    );
    return data.projectUpdate;
  }

  async deleteProject(projectId: string): Promise<boolean> {
    await this.graphql(
      `
      mutation($id: String!) { projectDelete(id: $id) }
    `,
      { id: projectId }
    );
    return true;
  }

  async getProjectMembers(projectId: string): Promise<any[]> {
    let data = await this.graphql<{ projectMembers: any[] }>(
      `
      query($projectId: String!) {
        projectMembers(projectId: $projectId) {
          id name email avatar role
        }
      }
    `,
      { projectId }
    );
    return data.projectMembers;
  }

  async listRegions(projectId?: string): Promise<any[]> {
    let data = await this.graphql<{ regions: any[] }>(
      `
      query($projectId: String) {
        regions(projectId: $projectId) {
          id name region country location workspaceId
        }
      }
    `,
      { projectId }
    );
    return data.regions;
  }

  // ─── Services ───

  async getService(serviceId: string): Promise<any> {
    let data = await this.graphql<{ service: any }>(
      `
      query($id: String!) {
        service(id: $id) { id name icon createdAt projectId }
      }
    `,
      { id: serviceId }
    );
    return data.service;
  }

  async getServiceInstance(serviceId: string, environmentId: string): Promise<any> {
    let data = await this.graphql<{ serviceInstance: any }>(
      `
      query($serviceId: String!, $environmentId: String!) {
        serviceInstance(serviceId: $serviceId, environmentId: $environmentId) {
          id serviceId environmentId serviceName startCommand buildCommand rootDirectory
          healthcheckPath region numReplicas cronSchedule
          restartPolicyType restartPolicyMaxRetries
          latestDeployment { id status createdAt }
        }
      }
    `,
      { serviceId, environmentId }
    );
    return data.serviceInstance;
  }

  async createService(input: {
    projectId: string;
    name?: string;
    branch?: string;
    source?: { repo?: string; image?: string };
  }): Promise<any> {
    let data = await this.graphql<{ serviceCreate: any }>(
      `
      mutation($input: ServiceCreateInput!) {
        serviceCreate(input: $input) { id name icon createdAt projectId }
      }
    `,
      { input }
    );
    return data.serviceCreate;
  }

  async updateService(
    serviceId: string,
    input: { name?: string; icon?: string }
  ): Promise<any> {
    let data = await this.graphql<{ serviceUpdate: any }>(
      `
      mutation($id: String!, $input: ServiceUpdateInput!) {
        serviceUpdate(id: $id, input: $input) { id name icon }
      }
    `,
      { id: serviceId, input }
    );
    return data.serviceUpdate;
  }

  async updateServiceInstance(
    serviceId: string,
    environmentId: string,
    input: {
      startCommand?: string;
      buildCommand?: string;
      rootDirectory?: string;
      healthcheckPath?: string;
      numReplicas?: number;
      region?: string;
      cronSchedule?: string;
    }
  ): Promise<boolean> {
    await this.graphql(
      `
      mutation($serviceId: String!, $environmentId: String!, $input: ServiceInstanceUpdateInput!) {
        serviceInstanceUpdate(serviceId: $serviceId, environmentId: $environmentId, input: $input)
      }
    `,
      { serviceId, environmentId, input }
    );
    return true;
  }

  async deleteService(serviceId: string): Promise<boolean> {
    await this.graphql(
      `
      mutation($id: String!) { serviceDelete(id: $id) }
    `,
      { id: serviceId }
    );
    return true;
  }

  async redeployService(serviceId: string, environmentId: string): Promise<boolean> {
    await this.graphql(
      `
      mutation($serviceId: String!, $environmentId: String!) {
        serviceInstanceRedeploy(serviceId: $serviceId, environmentId: $environmentId)
      }
    `,
      { serviceId, environmentId }
    );
    return true;
  }

  async deployService(input: {
    serviceId: string;
    environmentId: string;
    commitSha?: string;
  }): Promise<string> {
    let data = await this.graphql<{ serviceInstanceDeployV2: string }>(
      `
      mutation($serviceId: String!, $environmentId: String!, $commitSha: String) {
        serviceInstanceDeployV2(
          serviceId: $serviceId
          environmentId: $environmentId
          commitSha: $commitSha
        )
      }
    `,
      input
    );
    return data.serviceInstanceDeployV2;
  }

  // ─── Deployments ───

  async listDeployments(
    input: {
      projectId?: string;
      serviceId?: string;
      environmentId?: string;
      includeDeleted?: boolean;
    },
    first: number = 10,
    after?: string
  ): Promise<{ deployments: any[]; nextCursor: string | null }> {
    let data = await this.graphql<{
      deployments: {
        edges: { node: any }[];
        pageInfo: { hasNextPage: boolean; endCursor: string | null };
      };
    }>(
      `
      query($input: DeploymentListInput!, $first: Int, $after: String) {
        deployments(input: $input, first: $first, after: $after) {
          edges {
            node { id status createdAt url staticUrl projectId serviceId environmentId }
          }
          pageInfo { hasNextPage endCursor }
        }
      }
    `,
      { input, first, after }
    );
    let { edges, pageInfo } = data.deployments;
    if (pageInfo.hasNextPage && !pageInfo.endCursor)
      throw railwayServiceError(
        'Railway did not return a cursor for the next deployment page.'
      );
    return {
      deployments: edges.map(e => e.node),
      nextCursor: pageInfo.hasNextPage ? pageInfo.endCursor : null
    };
  }

  async getDeployment(deploymentId: string): Promise<any> {
    let data = await this.graphql<{ deployment: any }>(
      `
      query($id: String!) {
        deployment(id: $id) {
          id status createdAt url staticUrl
          projectId serviceId environmentId
          canRedeploy canRollback
          meta
        }
      }
    `,
      { id: deploymentId }
    );
    return data.deployment;
  }

  async redeployDeployment(deploymentId: string, usePreviousImageTag?: boolean): Promise<any> {
    let data = await this.graphql<{ deploymentRedeploy: any }>(
      `
      mutation($id: String!, $usePreviousImageTag: Boolean) {
        deploymentRedeploy(id: $id, usePreviousImageTag: $usePreviousImageTag) {
          id status createdAt url staticUrl serviceId environmentId
        }
      }
    `,
      { id: deploymentId, usePreviousImageTag }
    );
    return data.deploymentRedeploy;
  }

  async rollbackDeployment(deploymentId: string): Promise<boolean> {
    let data = await this.graphql<{ deploymentRollback: boolean }>(
      `
      mutation($id: String!) { deploymentRollback(id: $id) }
    `,
      { id: deploymentId }
    );
    return data.deploymentRollback;
  }

  async cancelDeployment(deploymentId: string): Promise<boolean> {
    await this.graphql(
      `
      mutation($id: String!) { deploymentCancel(id: $id) }
    `,
      { id: deploymentId }
    );
    return true;
  }

  async removeDeployment(deploymentId: string): Promise<boolean> {
    await this.graphql(
      `
      mutation($id: String!) { deploymentRemove(id: $id) }
    `,
      { id: deploymentId }
    );
    return true;
  }

  async restartDeployment(deploymentId: string): Promise<boolean> {
    await this.graphql(
      `
      mutation($id: String!) { deploymentRestart(id: $id) }
    `,
      { id: deploymentId }
    );
    return true;
  }

  async stopDeployment(deploymentId: string): Promise<boolean> {
    await this.graphql(
      `
      mutation($id: String!) { deploymentStop(id: $id) }
    `,
      { id: deploymentId }
    );
    return true;
  }

  async getBuildLogs(input: LogQueryInput & { deploymentId: string }): Promise<any[]> {
    let data = await this.graphql<{ buildLogs: any[] }>(
      `
      query(
        $deploymentId: String!
        $limit: Int
        $filter: String
        $startDate: DateTime
        $endDate: DateTime
      ) {
        buildLogs(
          deploymentId: $deploymentId
          limit: $limit
          filter: $filter
          startDate: $startDate
          endDate: $endDate
        ) {
          timestamp message severity
        }
      }
    `,
      input
    );
    return data.buildLogs;
  }

  async getDeploymentLogs(input: LogQueryInput & { deploymentId: string }): Promise<any[]> {
    let data = await this.graphql<{ deploymentLogs: any[] }>(
      `
      query(
        $deploymentId: String!
        $limit: Int
        $filter: String
        $startDate: DateTime
        $endDate: DateTime
      ) {
        deploymentLogs(
          deploymentId: $deploymentId
          limit: $limit
          filter: $filter
          startDate: $startDate
          endDate: $endDate
        ) {
          timestamp message severity
        }
      }
    `,
      input
    );
    return data.deploymentLogs;
  }

  async getHttpLogs(input: LogQueryInput & { deploymentId: string }): Promise<any[]> {
    // Railway ignores the legacy startDate/endDate args on httpLogs; the window is
    // expressed as beforeDate (oldest) .. anchorDate (newest) with beforeLimit.
    let data = await this.graphql<{ httpLogs: any[] }>(
      `
      query(
        $deploymentId: String!
        $beforeLimit: Int
        $filter: String
        $beforeDate: String
        $anchorDate: String
      ) {
        httpLogs(
          deploymentId: $deploymentId
          beforeLimit: $beforeLimit
          filter: $filter
          beforeDate: $beforeDate
          anchorDate: $anchorDate
        ) {
          timestamp requestId method path host httpStatus responseDetails
          totalDuration upstreamRqDuration rxBytes txBytes srcIp clientUa edgeRegion
        }
      }
    `,
      {
        deploymentId: input.deploymentId,
        beforeLimit: input.limit,
        filter: input.filter,
        beforeDate: input.startDate,
        anchorDate: input.endDate
      }
    );
    return data.httpLogs;
  }

  // ─── Environments ───

  async listEnvironments(projectId: string): Promise<any[]> {
    let data = await this.graphql<{ environments: { edges: { node: any }[] } }>(
      `
      query($projectId: String!) {
        environments(projectId: $projectId) {
          edges { node { id name createdAt } }
        }
      }
    `,
      { projectId }
    );
    return data.environments.edges.map(e => e.node);
  }

  async getEnvironment(environmentId: string): Promise<any> {
    let data = await this.graphql<{ environment: any }>(
      `
      query($id: String!) {
        environment(id: $id) {
          id name createdAt
          serviceInstances {
            edges { node { id serviceId serviceName latestDeployment { id status } } }
          }
        }
      }
    `,
      { id: environmentId }
    );
    return {
      ...data.environment,
      serviceInstances: data.environment.serviceInstances.edges.map((e: any) => e.node)
    };
  }

  async createEnvironment(input: {
    projectId: string;
    name: string;
    sourceEnvironmentId?: string;
  }): Promise<any> {
    let data = await this.graphql<{ environmentCreate: any }>(
      `
      mutation($input: EnvironmentCreateInput!) {
        environmentCreate(input: $input) { id name createdAt }
      }
    `,
      { input }
    );
    return data.environmentCreate;
  }

  async renameEnvironment(environmentId: string, name: string): Promise<any> {
    let data = await this.graphql<{ environmentRename: any }>(
      `
      mutation($id: String!, $input: EnvironmentRenameInput!) {
        environmentRename(id: $id, input: $input) { id name createdAt updatedAt }
      }
    `,
      { id: environmentId, input: { name } }
    );
    return data.environmentRename;
  }

  async deleteEnvironment(environmentId: string): Promise<boolean> {
    await this.graphql(
      `
      mutation($id: String!) { environmentDelete(id: $id) }
    `,
      { id: environmentId }
    );
    return true;
  }

  async getEnvironmentLogs(input: LogQueryInput & { environmentId: string }): Promise<any[]> {
    // Anchored log window: return up to beforeLimit logs between beforeDate (oldest)
    // and anchorDate (newest), with nothing after the anchor.
    let hasWindow = input.startDate !== undefined || input.endDate !== undefined;
    let anchorDate = hasWindow ? (input.endDate ?? new Date().toISOString()) : undefined;

    let data = await this.graphql<{ environmentLogs: any[] }>(
      `
      query(
        $environmentId: String!
        $beforeLimit: Int
        $filter: String
        $beforeDate: String
        $anchorDate: String
        $afterDate: String
        $afterLimit: Int
      ) {
        environmentLogs(
          environmentId: $environmentId
          beforeLimit: $beforeLimit
          filter: $filter
          beforeDate: $beforeDate
          anchorDate: $anchorDate
          afterDate: $afterDate
          afterLimit: $afterLimit
        ) {
          timestamp message severity
        }
      }
    `,
      {
        environmentId: input.environmentId,
        beforeLimit: input.limit,
        filter: input.filter,
        beforeDate: hasWindow ? (input.startDate ?? new Date(0).toISOString()) : undefined,
        anchorDate,
        afterDate: anchorDate,
        afterLimit: hasWindow ? 0 : undefined
      }
    );
    return data.environmentLogs;
  }

  // ─── Variables ───

  async getVariables(
    projectId: string,
    environmentId: string,
    serviceId?: string
  ): Promise<Record<string, string>> {
    let data = await this.graphql<{ variables: Record<string, string> }>(
      `
      query($projectId: String!, $environmentId: String!, $serviceId: String) {
        variables(projectId: $projectId, environmentId: $environmentId, serviceId: $serviceId)
      }
    `,
      { projectId, environmentId, serviceId }
    );
    return data.variables;
  }

  async upsertVariables(input: {
    projectId: string;
    environmentId: string;
    serviceId?: string;
    variables: Record<string, string>;
    replace?: boolean;
    skipDeploys?: boolean;
  }): Promise<boolean> {
    await this.graphql(
      `
      mutation($input: VariableCollectionUpsertInput!) { variableCollectionUpsert(input: $input) }
    `,
      { input }
    );
    return true;
  }

  async deleteVariable(input: {
    projectId: string;
    environmentId: string;
    serviceId?: string;
    name: string;
  }): Promise<boolean> {
    await this.graphql(
      `
      mutation($input: VariableDeleteInput!) { variableDelete(input: $input) }
    `,
      { input }
    );
    return true;
  }

  // ─── Domains ───

  async getDomains(
    projectId: string,
    environmentId: string,
    serviceId: string
  ): Promise<{
    serviceDomains: any[];
    customDomains: any[];
  }> {
    let data = await this.graphql<{ domains: any }>(
      `
      query($projectId: String!, $environmentId: String!, $serviceId: String!) {
        domains(projectId: $projectId, environmentId: $environmentId, serviceId: $serviceId) {
          serviceDomains { id domain suffix targetPort }
          customDomains {
            id domain
            status { dnsRecords { hostlabel requiredValue currentValue status } }
          }
        }
      }
    `,
      { projectId, environmentId, serviceId }
    );
    return data.domains;
  }

  async checkCustomDomainAvailability(domain: string): Promise<any> {
    let data = await this.graphql<{ customDomainAvailable: any }>(
      `
      query($domain: String!) {
        customDomainAvailable(domain: $domain) { available message }
      }
    `,
      { domain }
    );
    return data.customDomainAvailable;
  }

  async getCustomDomain(domainId: string, projectId: string): Promise<any> {
    let data = await this.graphql<{ customDomain: any }>(
      `
      query($id: String!, $projectId: String!) {
        customDomain(id: $id, projectId: $projectId) {
          id domain serviceId environmentId targetPort
          status {
            verified cdnProvider certificateStatus certificateStatusDetailed
            certificateErrorMessage certificateErrorType certificateRetryable
            dnsRecords { hostlabel requiredValue currentValue status }
          }
        }
      }
    `,
      { id: domainId, projectId }
    );
    return data.customDomain;
  }

  async createServiceDomain(input: {
    serviceId: string;
    environmentId: string;
    targetPort?: number;
  }): Promise<any> {
    let data = await this.graphql<{ serviceDomainCreate: any }>(
      `
      mutation($input: ServiceDomainCreateInput!) {
        serviceDomainCreate(input: $input) { id domain }
      }
    `,
      { input }
    );
    return data.serviceDomainCreate;
  }

  async deleteServiceDomain(domainId: string): Promise<boolean> {
    await this.graphql(
      `
      mutation($id: String!) { serviceDomainDelete(id: $id) }
    `,
      { id: domainId }
    );
    return true;
  }

  async createCustomDomain(input: {
    projectId: string;
    environmentId: string;
    serviceId: string;
    domain: string;
    targetPort?: number;
  }): Promise<any> {
    let data = await this.graphql<{ customDomainCreate: any }>(
      `
      mutation($input: CustomDomainCreateInput!) {
        customDomainCreate(input: $input) {
          id domain
          status { dnsRecords { hostlabel requiredValue status } }
        }
      }
    `,
      { input }
    );
    return data.customDomainCreate;
  }

  async deleteCustomDomain(domainId: string): Promise<boolean> {
    await this.graphql(
      `
      mutation($id: String!) { customDomainDelete(id: $id) }
    `,
      { id: domainId }
    );
    return true;
  }

  async updateCustomDomain(input: {
    domainId: string;
    environmentId: string;
    targetPort?: number;
  }): Promise<boolean> {
    await this.graphql(
      `
      mutation($id: String!, $environmentId: String!, $targetPort: Int) {
        customDomainUpdate(id: $id, environmentId: $environmentId, targetPort: $targetPort)
      }
    `,
      {
        id: input.domainId,
        environmentId: input.environmentId,
        targetPort: input.targetPort
      }
    );
    return true;
  }

  // ─── Volumes ───

  async listVolumes(projectId: string): Promise<any[]> {
    let data = await this.graphql<{ project: { volumes: { edges: { node: any }[] } } }>(
      `
      query($id: String!) {
        project(id: $id) {
          volumes { edges { node { id name createdAt } } }
        }
      }
    `,
      { id: projectId }
    );
    return data.project.volumes.edges.map(e => e.node);
  }

  async listEnvironmentVolumeInstances(environmentId: string): Promise<any[]> {
    let data = await this.graphql<{
      environment: { volumeInstances: { edges: { node: any }[] } };
    }>(
      `
      query($id: String!) {
        environment(id: $id) {
          volumeInstances {
            edges {
              node {
                id volumeId serviceId environmentId mountPath region
                state sizeMB currentSizeMB createdAt
                volume { name }
              }
            }
          }
        }
      }
    `,
      { id: environmentId }
    );
    return data.environment.volumeInstances.edges.map(e => e.node);
  }

  async createVolume(input: {
    projectId: string;
    serviceId: string;
    mountPath: string;
    environmentId?: string;
  }): Promise<any> {
    let data = await this.graphql<{ volumeCreate: any }>(
      `
      mutation($input: VolumeCreateInput!) {
        volumeCreate(input: $input) { id name }
      }
    `,
      { input }
    );
    return data.volumeCreate;
  }

  async getVolumeInstance(volumeInstanceId: string): Promise<any> {
    let data = await this.graphql<{ volumeInstance: any }>(
      `
      query($id: String!) {
        volumeInstance(id: $id) {
          id volumeId serviceId environmentId mountPath region
          state sizeMB currentSizeMB externalId createdAt
        }
      }
    `,
      { id: volumeInstanceId }
    );
    return data.volumeInstance;
  }

  async updateVolume(volumeId: string, input: { name?: string }): Promise<any> {
    let data = await this.graphql<{ volumeUpdate: any }>(
      `
      mutation($volumeId: String!, $input: VolumeUpdateInput!) {
        volumeUpdate(volumeId: $volumeId, input: $input) { id name }
      }
    `,
      { volumeId, input }
    );
    return data.volumeUpdate;
  }

  async deleteVolume(volumeId: string): Promise<boolean> {
    await this.graphql(
      `
      mutation($volumeId: String!) { volumeDelete(volumeId: $volumeId) }
    `,
      { volumeId }
    );
    return true;
  }

  async listVolumeBackups(volumeInstanceId: string): Promise<any[]> {
    let data = await this.graphql<{ volumeInstanceBackupList: any[] }>(
      `
      query($volumeInstanceId: String!) {
        volumeInstanceBackupList(volumeInstanceId: $volumeInstanceId) {
          id name createdAt expiresAt usedMB referencedMB volumeInstanceSizeMB
        }
      }
    `,
      { volumeInstanceId }
    );
    return data.volumeInstanceBackupList;
  }

  async createVolumeBackup(volumeInstanceId: string, name?: string): Promise<any> {
    let data = await this.graphql<{ volumeInstanceBackupCreate: any }>(
      `
      mutation($volumeInstanceId: String!, $name: String) {
        volumeInstanceBackupCreate(volumeInstanceId: $volumeInstanceId, name: $name) {
          workflowId
        }
      }
    `,
      { volumeInstanceId, name }
    );
    return data.volumeInstanceBackupCreate;
  }

  // ─── TCP Proxies ───

  async getTcpProxies(serviceId: string, environmentId: string): Promise<any[]> {
    let data = await this.graphql<{ tcpProxies: any[] }>(
      `
      query($serviceId: String!, $environmentId: String!) {
        tcpProxies(serviceId: $serviceId, environmentId: $environmentId) {
          id domain proxyPort applicationPort serviceId environmentId syncStatus createdAt
        }
      }
    `,
      { serviceId, environmentId }
    );
    return data.tcpProxies;
  }

  async createTcpProxy(input: {
    serviceId: string;
    environmentId: string;
    applicationPort: number;
  }): Promise<any> {
    let data = await this.graphql<{ tcpProxyCreate: any }>(
      `
      mutation($input: TCPProxyCreateInput!) {
        tcpProxyCreate(input: $input) {
          id domain proxyPort applicationPort serviceId environmentId syncStatus createdAt
        }
      }
    `,
      { input }
    );
    return data.tcpProxyCreate;
  }

  async deleteTcpProxy(tcpProxyId: string): Promise<boolean> {
    await this.graphql(
      `
      mutation($id: String!) { tcpProxyDelete(id: $id) }
    `,
      { id: tcpProxyId }
    );
    return true;
  }
}
