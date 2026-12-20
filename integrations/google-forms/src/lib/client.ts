import { createApiServiceError, createAxios } from 'slates';
import type {
  GoogleForm,
  GoogleFormResponse,
  GoogleFormsBatchUpdateRequest,
  GoogleFormsBatchUpdateResponse,
  GoogleFormsListResponsesResult,
  GoogleFormsListWatchesResult,
  GoogleFormsPublishState,
  GoogleFormsSetPublishSettingsResponse,
  GoogleFormsWatch
} from './types';

let safeSegment = (value: string) => {
  if (
    typeof value !== 'string' ||
    !value ||
    value === '.' ||
    value === '..' ||
    /[/\\]/.test(value) ||
    [...value].some(char => char.charCodeAt(0) < 0x20 || char.charCodeAt(0) === 0x7f)
  ) {
    throw createApiServiceError('Invalid Google Forms path identifier.', {
      reason: 'google_forms_invalid_path_segment'
    });
  }
  return encodeURIComponent(value);
};

export class GoogleFormsClient {
  private axios: ReturnType<typeof createAxios>;

  constructor(token: string) {
    this.axios = createAxios({
      baseURL: 'https://forms.googleapis.com/v1',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json'
      }
    });
  }

  async getCurrentUser(): Promise<{ id?: string }> {
    const response = await this.axios.get('https://www.googleapis.com/oauth2/v2/userinfo', {
      allowAbsoluteUrls: true
    });
    return response.data;
  }

  // ─── Forms ──────────────────────────────────────────────────────

  async createForm(title: string, documentTitle?: string): Promise<GoogleForm> {
    let body: any = {
      info: { title }
    };
    if (documentTitle) {
      body.info.documentTitle = documentTitle;
    }

    let response = await this.axios.post('/forms', body);
    return response.data as GoogleForm;
  }

  async getForm(formId: string): Promise<GoogleForm> {
    let response = await this.axios.get(`/forms/${safeSegment(formId)}`);
    return response.data as GoogleForm;
  }

  async batchUpdate(
    formId: string,
    request: GoogleFormsBatchUpdateRequest
  ): Promise<GoogleFormsBatchUpdateResponse> {
    let response = await this.axios.post(`/forms/${safeSegment(formId)}:batchUpdate`, request);
    return response.data as GoogleFormsBatchUpdateResponse;
  }

  async setPublishSettings(
    formId: string,
    publishState: GoogleFormsPublishState
  ): Promise<GoogleFormsSetPublishSettingsResponse> {
    let response = await this.axios.post(`/forms/${safeSegment(formId)}:setPublishSettings`, {
      publishSettings: { publishState },
      updateMask: 'publishState'
    });
    return response.data as GoogleFormsSetPublishSettingsResponse;
  }

  // ─── Responses ──────────────────────────────────────────────────

  async getResponse(formId: string, responseId: string): Promise<GoogleFormResponse> {
    let response = await this.axios.get(
      `/forms/${safeSegment(formId)}/responses/${safeSegment(responseId)}`
    );
    return response.data as GoogleFormResponse;
  }

  async listResponses(
    formId: string,
    params?: {
      filter?: string;
      pageSize?: number;
      pageToken?: string;
    }
  ): Promise<GoogleFormsListResponsesResult> {
    let query: Record<string, any> = {};
    if (params?.filter) query.filter = params.filter;
    if (params?.pageSize) query.pageSize = params.pageSize;
    if (params?.pageToken) query.pageToken = params.pageToken;

    let response = await this.axios.get(`/forms/${safeSegment(formId)}/responses`, {
      params: query
    });
    return response.data as GoogleFormsListResponsesResult;
  }

  async listAllResponses(formId: string, filter?: string): Promise<GoogleFormResponse[]> {
    let allResponses: GoogleFormResponse[] = [];
    let pageToken: string | undefined;

    do {
      let result = await this.listResponses(formId, {
        filter,
        pageSize: 5000,
        pageToken
      });

      if (result.responses) {
        allResponses.push(...result.responses);
      }
      pageToken = result.nextPageToken;
    } while (pageToken);

    return allResponses;
  }

  // ─── Watches ────────────────────────────────────────────────────

  async createWatch(
    formId: string,
    eventType: string,
    topicName: string,
    watchId?: string
  ): Promise<GoogleFormsWatch> {
    let body: any = {
      watch: {
        eventType,
        target: {
          topic: { topicName }
        }
      }
    };
    if (watchId) {
      body.watchId = watchId;
    }

    let response = await this.axios.post(`/forms/${safeSegment(formId)}/watches`, body);
    return response.data as GoogleFormsWatch;
  }

  async deleteWatch(formId: string, watchId: string): Promise<void> {
    await this.axios.delete(`/forms/${safeSegment(formId)}/watches/${safeSegment(watchId)}`);
  }

  async listWatches(formId: string): Promise<GoogleFormsWatch[]> {
    let response = await this.axios.get(`/forms/${safeSegment(formId)}/watches`);
    let data = response.data as GoogleFormsListWatchesResult;
    return data.watches || [];
  }

  async renewWatch(formId: string, watchId: string): Promise<GoogleFormsWatch> {
    let response = await this.axios.post(
      `/forms/${safeSegment(formId)}/watches/${safeSegment(watchId)}:renew`
    );
    return response.data as GoogleFormsWatch;
  }
}
