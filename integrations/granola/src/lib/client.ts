import { createAuthenticatedAxios, pickDefined, requestAxiosData } from 'slates';
import { granolaApiError, granolaAxiosErrorMapping } from './errors';
import type { DetailedMeeting } from './provider';
import {
  mapDetailedMeeting,
  mapFolder,
  mapMeetingSummary,
  mapTranscriptItem,
  parseDetailedMeeting,
  parseProviderResponse,
  providerFolderListSchema,
  providerMeetingListSchema,
  providerTranscriptPageSchema
} from './provider';

export type GranolaListMeetingsParams = {
  createdBefore?: string;
  createdAfter?: string;
  updatedAfter?: string;
  folderId?: string;
  cursor?: string;
  pageSize: number;
};

let toUtcTimestamp = (value?: string) => {
  if (value === undefined || /^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  let time = new Date(value);
  return Number.isNaN(time.getTime()) ? value : time.toISOString().replace(/\.000Z$/, 'Z');
};

export class GranolaClient {
  private http: ReturnType<typeof createAuthenticatedAxios>;

  constructor(auth: { token: string }) {
    this.http = createAuthenticatedAxios({
      baseURL: 'https://public-api.granola.ai',
      errorMapping: granolaAxiosErrorMapping,
      authHeader: { value: `Bearer ${auth.token}` },
      allowAbsoluteUrls: false,
      maxRedirects: 0,
      contentType: false,
      headers: {
        Accept: 'application/json'
      }
    });
  }

  private async get(
    operation: string,
    path: string,
    params: Record<string, unknown>,
    meetingId?: string
  ) {
    return requestAxiosData<unknown>(
      operation,
      () => this.http.get(path, { params: pickDefined(params) }),
      (error, requestOperation) =>
        granolaApiError(error, requestOperation, meetingId ? { meetingId } : {})
    );
  }

  listWebhookEndpoints() {
    return this.get('list webhook endpoints', '/v1/webhook-endpoints', {});
  }

  createWebhookEndpoint(input: { url: string; scopes: string[]; events: string[] }) {
    return requestAxiosData<unknown>(
      'create webhook endpoint',
      () =>
        this.http.post('/v1/webhook-endpoints', input, {
          headers: { 'Content-Type': 'application/json' }
        }),
      granolaApiError
    );
  }

  deleteWebhookEndpoint(endpointId: string) {
    return requestAxiosData<unknown>(
      'delete webhook endpoint',
      () => this.http.delete(`/v1/webhook-endpoints/${encodeURIComponent(endpointId)}`),
      granolaApiError
    );
  }

  async listMeetingFolders(params: { cursor?: string; pageSize: number }) {
    let operation = 'list meeting folders';
    let data = await this.get(operation, '/v1/folders', {
      cursor: params.cursor,
      page_size: params.pageSize
    });
    let page = parseProviderResponse(providerFolderListSchema, data, operation);

    return {
      folders: page.folders.map(mapFolder),
      hasMore: page.hasMore,
      cursor: page.cursor
    };
  }

  async listMeetings(params: GranolaListMeetingsParams) {
    let operation = 'list meetings';
    let data = await this.get(operation, '/v1/notes', {
      created_before: toUtcTimestamp(params.createdBefore),
      created_after: toUtcTimestamp(params.createdAfter),
      updated_after: toUtcTimestamp(params.updatedAfter),
      folder_id: params.folderId,
      cursor: params.cursor,
      page_size: params.pageSize
    });
    let page = parseProviderResponse(providerMeetingListSchema, data, operation);

    return {
      meetings: page.notes.map(mapMeetingSummary),
      hasMore: page.hasMore,
      cursor: page.cursor
    };
  }

  async getMeeting(meetingId: string) {
    let operation = `get meeting ${meetingId}`;
    let data = await this.get(
      operation,
      `/v1/notes/${encodeURIComponent(meetingId)}`,
      {},
      meetingId
    );
    return mapDetailedMeeting(parseDetailedMeeting(data, operation));
  }

  async getMeetings(meetingIds: string[]) {
    let meetings: DetailedMeeting[] = [];

    for (let meetingId of meetingIds) {
      meetings.push(await this.getMeeting(meetingId));
    }

    return meetings;
  }

  async getMeetingTranscript(params: {
    meetingId: string;
    cursor?: string;
    pageSize: number;
  }) {
    let operation = `get transcript for meeting ${params.meetingId}`;
    let data = await this.get(
      operation,
      `/v1/notes/${encodeURIComponent(params.meetingId)}/transcript`,
      {
        cursor: params.cursor,
        page_size: params.pageSize
      },
      params.meetingId
    );
    let page = parseProviderResponse(providerTranscriptPageSchema, data, operation);

    return {
      meetingId: params.meetingId,
      transcript: page.transcript.map(mapTranscriptItem),
      hasMore: page.hasMore,
      cursor: page.cursor
    };
  }
}
