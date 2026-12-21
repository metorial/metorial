import { buildApiServiceError, createApiServiceError, createAxios } from 'slates';
import { safeSegment } from '../../../lib/safe-segment';

export let ZOHO_BIGIN_API_ORIGINS = {
  us: 'https://www.zohoapis.com',
  cn: 'https://www.zohoapis.com.cn',
  eu: 'https://www.zohoapis.eu',
  in: 'https://www.zohoapis.in',
  au: 'https://www.zohoapis.com.au',
  jp: 'https://www.zohoapis.jp',
  ca: 'https://www.zohoapis.ca',
  sa: 'https://www.zohoapis.sa'
} as const;

let zohoBiginApiOriginSet = new Set<string>(Object.values(ZOHO_BIGIN_API_ORIGINS));

let requireBiginClientAuth = (params: { token: string; apiDomain: string }) => {
  if (typeof params?.token !== 'string' || !params.token) {
    throw createApiServiceError(
      'Zoho Bigin authentication state is missing an access token. Reconnect the account.'
    );
  }
  if (typeof params.apiDomain !== 'string' || !zohoBiginApiOriginSet.has(params.apiDomain)) {
    throw createApiServiceError(
      'Zoho Bigin authentication state has an invalid API domain. Reconnect the account.'
    );
  }

  return params;
};

export class BiginClient {
  private axios;

  constructor(params: { token: string; apiDomain: string }) {
    let auth = requireBiginClientAuth(params);
    this.axios = createAxios({
      baseURL: `${auth.apiDomain}/bigin/v2`,
      allowAbsoluteUrls: false,
      headers: {
        Authorization: `Zoho-oauthtoken ${auth.token}`
      }
    });

    this.axios.interceptors?.response?.use(
      response => response,
      error =>
        Promise.reject(
          buildApiServiceError(error, {
            providerLabel: 'Zoho Bigin',
            operation: 'API request',
            reason: 'zoho_bigin_api_error'
          })
        )
    );
  }

  // ─── Records ───────────────────────────────────────────────

  async getRecords(
    module: string,
    options?: {
      fields?: string;
      sortBy?: string;
      sortOrder?: string;
      page?: number;
      perPage?: number;
      cvid?: string;
      pageToken?: string;
    }
  ): Promise<any> {
    let response = await this.axios.get(`/${safeSegment(module)}`, {
      params: options
        ? {
            fields: options.fields,
            sort_by: options.sortBy,
            sort_order: options.sortOrder,
            page: options.page,
            per_page: options.perPage,
            cvid: options.cvid,
            page_token: options.pageToken
          }
        : undefined
    });
    return response.data;
  }

  async getRecord(module: string, recordId: string): Promise<any> {
    let response = await this.axios.get(`/${safeSegment(module)}/${safeSegment(recordId)}`);
    return response.data;
  }

  async createRecords(
    module: string,
    records: Record<string, any>[],
    trigger?: string[]
  ): Promise<any> {
    if (!records.length || records.length > 100)
      throw createApiServiceError('Provide between 1 and 100 records.');
    let body: Record<string, any> = { data: records };
    if (trigger) {
      body.trigger = trigger;
    }
    let response = await this.axios.post(`/${safeSegment(module)}`, body);
    return response.data;
  }

  async updateRecords(module: string, records: Record<string, any>[]): Promise<any> {
    if (!records.length || records.length > 100)
      throw createApiServiceError('Provide between 1 and 100 records.');
    if (records.some(record => typeof record.id !== 'string' || !record.id.trim()))
      throw createApiServiceError('Each updated record must include a non-empty string id.');
    let response = await this.axios.put(`/${safeSegment(module)}`, { data: records });
    return response.data;
  }

  async updateRecord(
    module: string,
    recordId: string,
    record: Record<string, any>
  ): Promise<any> {
    let response = await this.axios.put(`/${safeSegment(module)}/${safeSegment(recordId)}`, {
      data: [record]
    });
    return response.data;
  }

  async deleteRecords(module: string, ids: string[]): Promise<any> {
    if (!ids.length || ids.length > 100 || ids.some(id => !id.trim()))
      throw createApiServiceError('Provide between 1 and 100 non-empty record IDs.');
    let response = await this.axios.delete(`/${safeSegment(module)}`, {
      params: { ids: ids.join(',') }
    });
    return response.data;
  }

  async upsertRecords(
    module: string,
    records: Record<string, any>[],
    duplicateCheckFields?: string[]
  ): Promise<any> {
    if (!records.length || records.length > 100)
      throw createApiServiceError('Provide between 1 and 100 records.');
    let body: Record<string, any> = { data: records };
    if (duplicateCheckFields && duplicateCheckFields.length > 0) {
      body.duplicate_check_fields = duplicateCheckFields;
    }
    let response = await this.axios.post(`/${safeSegment(module)}/upsert`, body);
    return response.data;
  }

  // ─── Search ────────────────────────────────────────────────

  async searchRecords(
    module: string,
    options: {
      criteria?: string;
      email?: string;
      phone?: string;
      word?: string;
      page?: number;
      perPage?: number;
    }
  ): Promise<any> {
    let response = await this.axios.get(`/${safeSegment(module)}/search`, {
      params: {
        criteria: options.criteria,
        email: options.email,
        phone: options.phone,
        word: options.word,
        page: options.page,
        per_page: options.perPage
      }
    });
    return response.data;
  }

  // ─── Related Records ──────────────────────────────────────

  async getRelatedRecords(
    module: string,
    recordId: string,
    relatedModule: string,
    options?: {
      fields?: string;
      page?: number;
      perPage?: number;
    }
  ): Promise<any> {
    let response = await this.axios.get(
      `/${safeSegment(module)}/${safeSegment(recordId)}/${safeSegment(relatedModule)}`,
      {
        params: options
          ? {
              fields: options.fields,
              page: options.page,
              per_page: options.perPage
            }
          : undefined
      }
    );
    return response.data;
  }

  async updateRelatedRecord(
    module: string,
    recordId: string,
    relatedModule: string,
    relatedRecordId: string,
    data: Record<string, any>
  ): Promise<any> {
    let response = await this.axios.put(
      `/${safeSegment(module)}/${safeSegment(recordId)}/${safeSegment(relatedModule)}/${safeSegment(relatedRecordId)}`,
      { data: [data] }
    );
    return response.data;
  }

  async delinkRelatedRecord(
    module: string,
    recordId: string,
    relatedModule: string,
    relatedRecordId: string
  ): Promise<any> {
    let response = await this.axios.delete(
      `/${safeSegment(module)}/${safeSegment(recordId)}/${safeSegment(relatedModule)}/${safeSegment(relatedRecordId)}`
    );
    return response.data;
  }

  // ─── Notes ─────────────────────────────────────────────────

  async getNotes(
    module: string,
    recordId: string,
    options?: {
      page?: number;
      perPage?: number;
    }
  ): Promise<any> {
    let response = await this.axios.get(
      `/${safeSegment(module)}/${safeSegment(recordId)}/Notes`,
      {
        params: {
          fields:
            'id,Note_Title,Note_Content,Created_Time,Modified_Time,Owner,Parent_Id,se_module',
          page: options?.page,
          per_page: options?.perPage
        }
      }
    );
    return response.data;
  }

  async createNote(
    module: string,
    recordId: string,
    note: { title?: string; content: string }
  ): Promise<any> {
    let response = await this.axios.post(
      `/${safeSegment(module)}/${safeSegment(recordId)}/Notes`,
      {
        data: [
          {
            Note_Title: note.title || '',
            Note_Content: note.content
          }
        ]
      }
    );
    return response.data;
  }

  async updateNote(noteId: string, note: { title?: string; content?: string }): Promise<any> {
    let body: Record<string, any> = { id: noteId };
    if (note.title !== undefined) body.Note_Title = note.title;
    if (note.content !== undefined) body.Note_Content = note.content;
    let response = await this.axios.put(`/Notes/${safeSegment(noteId)}`, { data: [body] });
    return response.data;
  }

  async deleteNote(noteId: string): Promise<any> {
    let response = await this.axios.delete(`/Notes/${safeSegment(noteId)}`);
    return response.data;
  }

  // ─── Tags ──────────────────────────────────────────────────

  async getTags(module: string): Promise<any> {
    let response = await this.axios.get(`/settings/tags`, {
      params: { module }
    });
    return response.data;
  }

  async createTag(module: string, names: string[]): Promise<any> {
    let response = await this.axios.post(
      `/settings/tags`,
      {
        tags: names.map(name => ({ name }))
      },
      {
        params: { module }
      }
    );
    return response.data;
  }

  async addTagsToRecords(
    module: string,
    recordIds: string[],
    tagNames: string[],
    overWrite?: boolean
  ): Promise<any> {
    let response = await this.axios.post(
      `/${safeSegment(module)}/actions/add_tags`,
      {
        tags: tagNames.map(name => ({ name })),
        ids: recordIds
      },
      {
        params: { over_write: overWrite || false }
      }
    );
    return response.data;
  }

  async removeTagsFromRecord(
    module: string,
    recordId: string,
    tagNames: string[]
  ): Promise<any> {
    let response = await this.axios.post(
      `/${safeSegment(module)}/${safeSegment(recordId)}/actions/remove_tags`,
      null,
      {
        params: { tag_names: tagNames.join(',') }
      }
    );
    return response.data;
  }

  async deleteTag(tagId: string): Promise<any> {
    let response = await this.axios.delete(`/settings/tags/${safeSegment(tagId)}`);
    return response.data;
  }

  // ─── Metadata ──────────────────────────────────────────────

  async getModules(): Promise<any> {
    let response = await this.axios.get(`/settings/modules`);
    return response.data;
  }

  async getFields(module: string): Promise<any> {
    let response = await this.axios.get(`/settings/fields`, {
      params: { module }
    });
    return response.data;
  }

  async getLayouts(module: string): Promise<any> {
    let response = await this.axios.get(`/settings/layouts`, {
      params: { module }
    });
    return response.data;
  }

  async getCustomViews(module: string): Promise<any> {
    let response = await this.axios.get(`/settings/custom_views`, {
      params: { module }
    });
    return response.data;
  }

  async getRelatedLists(module: string): Promise<any> {
    let response = await this.axios.get(`/settings/related_lists`, {
      params: { module }
    });
    return response.data;
  }

  // ─── Users ─────────────────────────────────────────────────

  async getUsers(type?: string, page?: number, perPage?: number): Promise<any> {
    let response = await this.axios.get(`/users`, {
      params: { type: type || 'AllUsers', page, per_page: perPage }
    });
    return response.data;
  }

  async getUser(userId: string): Promise<any> {
    let response = await this.axios.get(`/users/${safeSegment(userId)}`);
    return response.data;
  }

  // ─── Organization ─────────────────────────────────────────

  async getOrganization(): Promise<any> {
    let response = await this.axios.get(`/org`);
    return response.data;
  }
}
