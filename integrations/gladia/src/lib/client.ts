import {
  buildApiServiceError,
  createApiServiceError,
  createAxios,
  requestAxiosData
} from 'slates';
import type { GladiaApiRegion } from '../auth';
import type {
  ListTranscriptionsParams,
  ListTranscriptionsResponse,
  LiveSessionInitResponse,
  LiveSessionRequestParams,
  TranscriptionInitResponse,
  TranscriptionRequestParams,
  TranscriptionResponse,
  UploadResponse
} from './types';

const regionalHosts = {
  eu: 'https://eu.api.gladia.io',
  us: 'https://us.api.gladia.io'
} as const;

export class Client {
  private axios;
  private readonly apiRegion: GladiaApiRegion | undefined;

  constructor(params: { token: string; apiRegion?: GladiaApiRegion }) {
    let region = params.apiRegion;
    if (region !== undefined && region !== 'eu' && region !== 'us') {
      throw createApiServiceError('Select a supported Gladia Connect workspace region.');
    }
    this.apiRegion = region;
    this.axios = createAxios({
      baseURL: region === undefined ? 'https://api.gladia.io' : regionalHosts[region],
      timeout: 60000,
      maxRedirects: 0,
      headers: {
        'x-gladia-key': params.token,
        'Content-Type': 'application/json'
      }
    });
  }

  async uploadAudioFromUrl(audioUrl: string): Promise<UploadResponse> {
    return this.request<UploadResponse>('upload audio', () =>
      this.axios.post('/v2/upload', { audio_url: audioUrl })
    );
  }

  async initiateTranscription(
    params: TranscriptionRequestParams
  ): Promise<TranscriptionInitResponse> {
    return this.request<TranscriptionInitResponse>('initiate transcription', () =>
      this.axios.post('/v2/pre-recorded', params)
    );
  }

  async getTranscription(transcriptionId: string): Promise<TranscriptionResponse> {
    return this.request<TranscriptionResponse>('get transcription', () =>
      this.axios.get(`/v2/pre-recorded/${encodeURIComponent(transcriptionId)}`)
    );
  }

  async deleteTranscription(transcriptionId: string): Promise<void> {
    await this.request('delete transcription', () =>
      this.axios.delete(`/v2/pre-recorded/${encodeURIComponent(transcriptionId)}`)
    );
  }

  async initiateLiveSession(
    params: LiveSessionRequestParams
  ): Promise<LiveSessionInitResponse> {
    let { region, ...body } = params;
    if (region && this.apiRegion) {
      // On Connect the host selects the region; older callers may still pass
      // a region hint, but it must agree with the connected workspace.
      const allowed = [this.apiRegion, `${this.apiRegion}1`, `${this.apiRegion}-west`];
      if (!allowed.includes(region.toLowerCase())) {
        throw createApiServiceError(
          'The live session region must match the Gladia Connect workspace.'
        );
      }
      region = undefined;
    } else if (region && !['eu-west', 'us-west'].includes(region)) {
      throw createApiServiceError('region must be eu-west or us-west.');
    }
    return this.request<LiveSessionInitResponse>('initiate live session', () =>
      this.axios.post('/v2/live', body, { params: { region } })
    );
  }

  async getLiveSessionResult(sessionId: string): Promise<TranscriptionResponse> {
    return this.request<TranscriptionResponse>('get live session result', () =>
      this.axios.get(`/v2/live/${encodeURIComponent(sessionId)}`)
    );
  }

  async deleteLiveSession(sessionId: string): Promise<void> {
    await this.request('delete live session', () =>
      this.axios.delete(`/v2/live/${encodeURIComponent(sessionId)}`)
    );
  }

  async listTranscriptions(
    params: ListTranscriptionsParams
  ): Promise<ListTranscriptionsResponse> {
    let { kind = 'pre-recorded', ...query } = params;
    return this.request<ListTranscriptionsResponse>('list transcriptions', () =>
      this.axios.get(`/v2/${kind}`, {
        params: query,
        // Gladia documents repeated status query parameters, not status[] keys.
        paramsSerializer: { indexes: null }
      })
    );
  }

  private request<T>(
    operation: string,
    run: Parameters<typeof requestAxiosData<T>>[1]
  ): Promise<T> {
    return requestAxiosData(operation, run, (error, action) =>
      buildApiServiceError(error, {
        parent: {},
        providerLabel: 'Gladia',
        reason: 'gladia_api_error',
        operation: action,
        nestedKeys: ['errors', 'validation_errors']
      })
    );
  }

  async pollTranscriptionUntilDone(
    transcriptionId: string,
    maxAttempts: number = 60,
    intervalMs: number = 5000
  ): Promise<TranscriptionResponse> {
    for (let i = 0; i < maxAttempts; i++) {
      let result: TranscriptionResponse;
      try {
        result = await this.getTranscription(transcriptionId);
      } catch (error) {
        let serviceError = buildApiServiceError(error, {
          providerLabel: 'Gladia',
          reason: 'gladia_api_error',
          operation: 'poll transcription'
        });
        let remediation = `Transcription ${transcriptionId} could not be checked. Call get_transcription again to retrieve its status.`;
        serviceError.data.message = `${serviceError.data.message} ${remediation}`;
        serviceError.data.transcriptionId = transcriptionId;
        serviceError.message = `${serviceError.message} ${remediation}`;
        throw serviceError;
      }
      if (result.status === 'done' || result.status === 'error') {
        return result;
      }
      if (i < maxAttempts - 1) await new Promise(resolve => setTimeout(resolve, intervalMs));
    }
    throw createApiServiceError(
      `Transcription ${transcriptionId} is still processing. Call get_transcription again to retrieve its result.`,
      { reason: 'gladia_polling_timeout' }
    );
  }
}
