import { buildApiServiceError, createApiServiceError, createAuthenticatedAxios } from 'slates';

// Site Audit v4 uses the Apikey header, unlike the older Projects endpoints.
// https://developer.semrush.com/api/v4/projects/site-audit/overview/
export class SemrushSiteAuditClient {
  private axios;

  constructor(apiKey: string) {
    this.axios = createAuthenticatedAxios({
      baseURL: 'https://api.semrush.com',
      allowAbsoluteUrls: false,
      maxRedirects: 0,
      authHeader: { value: `Apikey ${apiKey}` },
      errorAdapter: error =>
        buildApiServiceError(error, {
          providerLabel: 'Semrush',
          reason: 'upstream_http_error'
        })
    });
  }

  async getCampaign(campaignId: number): Promise<unknown> {
    if (!Number.isSafeInteger(campaignId) || campaignId < 1)
      throw createApiServiceError('Provide a positive numeric Site Audit campaign ID.');
    const response = await this.axios.get(
      `/apis/v4/site-audit/v1/campaigns/${campaignId}/overview`
    );
    return response.data;
  }
}
