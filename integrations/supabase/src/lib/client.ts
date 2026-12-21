import { isServiceError, ServiceError, timeoutError } from '@lowerdeck/error';
import { createAxios } from 'slates';
import { assertValidProjectRef, encodePathSegment, supabaseApiError } from './errors';

let projectPath = (projectRef: string) => {
  assertValidProjectRef(projectRef);
  return encodeURIComponent(projectRef);
};

export class ManagementClient {
  private http: ReturnType<typeof createAxios>;

  constructor(token: string) {
    this.http = createAxios({
      baseURL: 'https://api.supabase.com/v1',
      allowAbsoluteUrls: false,
      headers: {
        Authorization: `Bearer ${token}`
      }
    });

    this.http.interceptors.response.use(
      response => response,
      error => Promise.reject(supabaseApiError(error, 'Management API request'))
    );
  }

  // ─── Organizations ──────────────────────────────────────────

  async listOrganizations() {
    let response = await this.http.get('/organizations');
    return response.data;
  }

  async getOrganization(organizationId: string) {
    let response = await this.http.get(
      `/organizations/${encodePathSegment(organizationId, 'organizationId')}`
    );
    return response.data;
  }

  async createOrganization(name: string) {
    let response = await this.http.post('/organizations', { name });
    return response.data;
  }

  async listOrganizationMembers(slug: string) {
    let response = await this.http.get(
      `/organizations/${encodePathSegment(slug, 'slug')}/members`
    );
    return response.data;
  }

  // ─── Projects ───────────────────────────────────────────────

  async listProjects() {
    let response = await this.http.get('/projects');
    return response.data;
  }

  async getProject(projectRef: string) {
    let response = await this.http.get(`/projects/${projectPath(projectRef)}`);
    return response.data;
  }

  async createProject(data: {
    name: string;
    organizationId: string;
    region: string;
    dbPass: string;
    plan?: string;
  }) {
    let response = await this.http.post('/projects', {
      name: data.name,
      organization_id: data.organizationId,
      region: data.region,
      db_pass: data.dbPass,
      plan: data.plan ?? 'free'
    });
    return response.data;
  }

  async deleteProject(projectRef: string) {
    let response = await this.http.delete(`/projects/${projectPath(projectRef)}`);
    return response.data;
  }

  async pauseProject(projectRef: string) {
    let response = await this.http.post(`/projects/${projectPath(projectRef)}/pause`);
    return response.data;
  }

  async restoreProject(projectRef: string) {
    let response = await this.http.post(`/projects/${projectPath(projectRef)}/restore`);
    return response.data;
  }

  // ─── Project API Keys ──────────────────────────────────────

  async getProjectApiKeys(projectRef: string, options: { reveal?: boolean } = {}) {
    let response = await this.http.get(`/projects/${projectPath(projectRef)}/api-keys`, {
      params: {
        reveal: options.reveal ?? true
      }
    });
    return response.data;
  }

  // ─── Database ──────────────────────────────────────────────

  async runQuery(projectRef: string, query: string) {
    let response = await this.http.post(
      `/projects/${projectPath(projectRef)}/database/query`,
      {
        query
      }
    );
    return response.data;
  }

  // ─── Edge Functions ────────────────────────────────────────

  async listEdgeFunctions(projectRef: string) {
    let response = await this.http.get(`/projects/${projectPath(projectRef)}/functions`);
    return response.data;
  }

  async getEdgeFunction(projectRef: string, functionSlug: string) {
    let response = await this.http.get(
      `/projects/${projectPath(projectRef)}/functions/${encodePathSegment(functionSlug, 'functionSlug')}`
    );
    return response.data;
  }

  async createEdgeFunction(
    projectRef: string,
    data: {
      name: string;
      slug: string;
      body: string;
      verifyJwt?: boolean;
      entrypointPath?: string;
    }
  ) {
    let entrypointPath = data.entrypointPath ?? 'index.ts';
    let form = new FormData();
    form.append(
      'file',
      new Blob([data.body], { type: 'application/typescript' }),
      entrypointPath
    );
    form.append(
      'metadata',
      JSON.stringify({
        entrypoint_path: entrypointPath,
        name: data.name,
        verify_jwt: data.verifyJwt
      })
    );

    let response = await this.http.post(
      `/projects/${projectPath(projectRef)}/functions/deploy`,
      form,
      {
        params: {
          slug: data.slug
        }
      }
    );
    return response.data;
  }

  async updateEdgeFunction(
    projectRef: string,
    functionSlug: string,
    data: {
      name?: string;
      body?: string;
      verifyJwt?: boolean;
    }
  ) {
    let response = await this.http.patch(
      `/projects/${projectPath(projectRef)}/functions/${encodePathSegment(functionSlug, 'functionSlug')}`,
      {
        name: data.name,
        body: data.body,
        verify_jwt: data.verifyJwt
      }
    );
    return response.data;
  }

  async deleteEdgeFunction(projectRef: string, functionSlug: string) {
    let response = await this.http.delete(
      `/projects/${projectPath(projectRef)}/functions/${encodePathSegment(functionSlug, 'functionSlug')}`
    );
    return response.data;
  }

  async getEdgeFunctionBody(projectRef: string, functionSlug: string) {
    let response = await this.http.get(
      `/projects/${projectPath(projectRef)}/functions/${encodePathSegment(functionSlug, 'functionSlug')}/body`,
      {
        responseType: 'text'
      }
    );
    return response.data;
  }

  // ─── Secrets ───────────────────────────────────────────────

  async listSecrets(projectRef: string) {
    let response = await this.http.get(`/projects/${projectPath(projectRef)}/secrets`);
    return response.data;
  }

  async createSecrets(projectRef: string, secrets: Array<{ name: string; value: string }>) {
    let response = await this.http.post(
      `/projects/${projectPath(projectRef)}/secrets`,
      secrets
    );
    return response.data;
  }

  async deleteSecrets(projectRef: string, secretNames: string[]) {
    let response = await this.http.delete(`/projects/${projectPath(projectRef)}/secrets`, {
      data: secretNames
    });
    return response.data;
  }

  // ─── Storage Buckets ──────────────────────────────────────

  async listStorageBuckets(projectRef: string) {
    let response = await this.http.get(`/projects/${projectPath(projectRef)}/storage/buckets`);
    return response.data;
  }

  // ─── Custom Domains ───────────────────────────────────────

  async getCustomDomainConfig(projectRef: string) {
    let response = await this.http.get(`/projects/${projectPath(projectRef)}/custom-hostname`);
    return response.data;
  }

  // ─── Network Restrictions ─────────────────────────────────

  async getNetworkRestrictions(projectRef: string) {
    let response = await this.http.get(
      `/projects/${projectPath(projectRef)}/network-restrictions`
    );
    return response.data;
  }

  // ─── Auth Config ──────────────────────────────────────────

  async getAuthConfig(projectRef: string) {
    let response = await this.http.get(`/projects/${projectPath(projectRef)}/config/auth`);
    return response.data;
  }

  async updateAuthConfig(projectRef: string, config: Record<string, any>) {
    let response = await this.http.patch(
      `/projects/${projectPath(projectRef)}/config/auth`,
      config
    );
    return response.data;
  }

  // ─── Project Logs ─────────────────────────────────────────

  async getProjectLogs(
    projectRef: string,
    params: {
      sql?: string;
      startTimestamp?: string;
      endTimestamp?: string;
    }
  ) {
    let response = await this.http.get(
      `/projects/${projectPath(projectRef)}/analytics/endpoints/logs.all`,
      {
        params: {
          iso_timestamp_start: params.startTimestamp,
          iso_timestamp_end: params.endTimestamp,
          sql: params.sql
        }
      }
    );
    return response.data;
  }

  async getProjectHealth(
    projectRef: string,
    params: {
      services: string[];
      timeoutMs?: number;
    }
  ) {
    let path = `/projects/${projectPath(projectRef)}/health`;
    let services = params.services.join(',');
    let startedAt = performance.now();
    try {
      let response = await this.http.get(path, {
        params: { services, timeout_ms: params.timeoutMs }
      });
      return response.data;
    } catch (error) {
      // Some deployments validate the query string before coercing timeout_ms to a number.
      if (
        !params.timeoutMs ||
        !isServiceError(error) ||
        error.data.reason !== 'supabase_api_error' ||
        (error.data.upstreamStatus != null && Number(error.data.upstreamStatus) !== 400) ||
        !/^Supabase API Management API request failed: (?:HTTP 400(?: Bad Request)?: )?timeout_ms: Invalid input: expected number, received string$/.test(
          error.data.message
        )
      ) {
        throw error;
      }
    }

    let remainingMs = params.timeoutMs - Math.ceil(performance.now() - startedAt);
    let expired = () =>
      new ServiceError(
        timeoutError({ message: 'The Supabase health check exceeded the requested timeout.' })
      );
    if (remainingMs <= 0) throw expired();
    let signal = AbortSignal.timeout(remainingMs);
    try {
      let response = await this.http.get(path, { params: { services }, signal });
      return response.data;
    } catch (error) {
      if (signal.aborted) throw expired();
      throw error;
    }
  }

  async getDatabaseOpenApi(projectRef: string, schema?: string) {
    let response = await this.http.get(
      `/projects/${projectPath(projectRef)}/database/openapi`,
      {
        params: {
          schema
        }
      }
    );
    return response.data;
  }

  async generateTypescriptTypes(projectRef: string, includedSchemas?: string) {
    let response = await this.http.get(
      `/projects/${projectPath(projectRef)}/types/typescript`,
      {
        params: {
          included_schemas: includedSchemas
        }
      }
    );
    return response.data;
  }

  // ─── Database Webhooks (pg_net + triggers) ────────────────

  async listDatabaseWebhooks(projectRef: string) {
    let query = `
      SELECT
        t.tgname as trigger_name,
        c.relname as table_name,
        n.nspname as schema_name,
        pg_get_triggerdef(t.oid) as trigger_definition
      FROM pg_trigger t
      JOIN pg_class c ON t.tgrelid = c.oid
      JOIN pg_namespace n ON c.relnamespace = n.oid
      WHERE NOT t.tgisinternal
      AND n.nspname NOT IN ('pg_catalog', 'information_schema')
      ORDER BY n.nspname, c.relname, t.tgname;
    `;
    return this.runQuery(projectRef, query);
  }
}
