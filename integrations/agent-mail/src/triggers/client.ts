import { buildApiServiceError, createAuthenticatedAxios, parseWithServiceError } from 'slates';
import { z } from 'zod';

const resourceId = z
  .string()
  .min(1)
  .max(512)
  .refine(value => value !== '.' && value !== '..');
export const scopeType = z.enum(['organization', 'pod', 'inbox']);
export const whoAmISchema = z.object({
  organization_id: resourceId,
  scope_type: scopeType,
  scope_id: resourceId,
  pod_id: resourceId.optional(),
  permissions: z.array(z.string())
});
export const scopeSchema = z.object({
  organizationId: resourceId,
  scope: scopeType,
  scopeId: resourceId,
  podId: resourceId.optional()
});
export type Scope = z.infer<typeof scopeSchema>;

const hookPath = (scope: Scope) => {
  const { scopeId, scope: type } = parseWithServiceError(
    scopeSchema,
    scope,
    'Invalid AgentMail webhook scope.'
  );
  if (type === 'organization') return '/webhooks';
  return `/${type === 'pod' ? 'pods' : 'inboxes'}/${encodeURIComponent(scopeId)}/webhooks`;
};
const hookId = (id: string) =>
  encodeURIComponent(parseWithServiceError(resourceId, id, 'Invalid AgentMail webhook ID.'));

export class TriggerClient {
  private http: ReturnType<typeof createAuthenticatedAxios>;

  constructor(token: string) {
    this.http = createAuthenticatedAxios({
      baseURL: 'https://api.agentmail.to/v0',
      authHeader: { value: `Bearer ${token}` },
      allowAbsoluteUrls: false,
      maxRedirects: 0,
      timeout: 8_000,
      errorAdapter: error =>
        buildApiServiceError(error, {
          providerLabel: 'AgentMail',
          reason: 'agentmail_webhook_api_error'
        })
    });
  }

  async whoAmI(): Promise<unknown> {
    return (await this.http.get('/auth/me')).data;
  }

  async create(
    scope: Scope,
    url: string,
    eventTypes: string[],
    clientId: string
  ): Promise<unknown> {
    return (
      await this.http.post(hookPath(scope), {
        url,
        event_types: eventTypes,
        client_id: clientId
      })
    ).data;
  }

  async get(scope: Scope, webhookId: string): Promise<unknown> {
    return (await this.http.get(`${hookPath(scope)}/${hookId(webhookId)}`)).data;
  }

  async delete(scope: Scope, webhookId: string): Promise<void> {
    await this.http.delete(`${hookPath(scope)}/${hookId(webhookId)}`);
  }

  async list(scope: Scope, pageToken?: string): Promise<unknown> {
    return (
      await this.http.get(hookPath(scope), {
        params: { limit: 100, page_token: pageToken }
      })
    ).data;
  }
}
