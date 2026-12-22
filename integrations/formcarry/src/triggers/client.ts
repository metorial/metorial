import {
  buildApiServiceError,
  createApiServiceError,
  createAuthenticatedAxios,
  getApiErrorResponseWithBody,
  getUpstreamErrorStatus,
  isApiErrorRecord
} from 'slates';
import { z } from 'zod';

const errorEnvelope = z.object({ error: z.object({ code: z.string() }) });
const getErrorCode = (body: unknown) => {
  const parsed = errorEnvelope.safeParse(body);
  return parsed.success ? parsed.data.error.code : undefined;
};

export const isInvalidCursor = (error: unknown) =>
  getUpstreamErrorStatus(error) === 400 &&
  ((isApiErrorRecord(error) &&
    isApiErrorRecord(error.data) &&
    error.data.upstreamCode === 'invalid_cursor') ||
    getErrorCode(getApiErrorResponseWithBody(error)?.data) === 'invalid_cursor');

// Keep the Bearer API separate from the legacy API used by the tools.
export class TriggerClient {
  private http: ReturnType<typeof createAuthenticatedAxios>;

  constructor(token: string) {
    this.http = createAuthenticatedAxios({
      baseURL: 'https://api.formcarry.com/v1',
      allowAbsoluteUrls: false,
      authHeader: { name: 'Authorization', value: `Bearer ${token}` },
      errorAdapter: error =>
        buildApiServiceError(error, {
          providerLabel: 'Formcarry',
          reason: 'formcarry_api_error',
          extractResponse: getApiErrorResponseWithBody,
          extractUpstreamCode: (_error, response) => getErrorCode(response?.data)
        })
    });
  }

  static forTriggers(auth: { triggerToken?: string }) {
    if (!auth.triggerToken)
      throw createApiServiceError(
        'Add a current Formcarry API key with forms:read and submissions:read to enable submission events.'
      );
    return new TriggerClient(auth.triggerToken);
  }

  async getIdentity(): Promise<unknown> {
    return (await this.http.get('/me')).data;
  }

  async listForms(cursor?: string): Promise<unknown> {
    return (await this.http.get('/forms', { params: { cursor, limit: 100 } })).data;
  }

  async listSubmissions(
    formId: string,
    params: { created_after?: string; created_before?: string; cursor?: string; limit: number }
  ): Promise<unknown> {
    return (
      await this.http.get(`/forms/${encodeURIComponent(formId)}/submissions`, {
        params: { ...params, status: 'all' }
      })
    ).data;
  }
}
