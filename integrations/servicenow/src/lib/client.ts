import { createAxios } from 'slates';
import { servicenowApiError, servicenowServiceError } from './errors';

export interface ClientConfig {
  token: string;
  instanceName: string;
  authType: 'oauth' | 'basic';
}

export interface TableRecord {
  sys_id: string;
  [key: string]: any;
}

export interface TableResponse {
  result: TableRecord[];
}

export interface SingleRecordResponse {
  result: TableRecord;
}

export interface PaginatedResult {
  records: TableRecord[];
  totalCount?: number;
}

export interface CatalogItem {
  sys_id: string;
  name: string;
  short_description: string;
  category: string;
  price: string;
  [key: string]: any;
}

export interface AttachmentRecord {
  sys_id: string;
  file_name: string;
  table_name: string;
  table_sys_id: string;
  content_type: string;
  size_bytes: string;
  [key: string]: any;
}

export interface DownloadedAttachment {
  contentBase64: string;
  contentType?: string;
  sizeBytes: number;
}

let safeSegment = (value: string, label: string) => {
  if (
    typeof value !== 'string' ||
    !value ||
    value === '.' ||
    value === '..' ||
    /[/\\]/.test(value) ||
    /\p{Cc}/u.test(value)
  ) {
    throw servicenowServiceError(`Invalid ServiceNow ${label}.`);
  }
  return encodeURIComponent(value);
};

let queryValue = (value: string, label: string) => {
  if (/[\^\r\n]/.test(value)) {
    throw servicenowServiceError(
      `ServiceNow ${label} cannot contain "^" or line breaks because they would change the encoded query.`
    );
  }
  return value;
};

export class Client {
  private axios: ReturnType<typeof createAxios>;
  private baseUrl: string;

  constructor(config: ClientConfig) {
    if (
      typeof config.instanceName !== 'string' ||
      !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(config.instanceName)
    ) {
      throw servicenowServiceError(
        'ServiceNow instance name must be a single valid DNS label.'
      );
    }

    this.baseUrl = `https://${config.instanceName}.service-now.com`;

    let authHeader =
      config.authType === 'basic' ? `Basic ${config.token}` : `Bearer ${config.token}`;

    this.axios = createAxios({
      baseURL: this.baseUrl,
      headers: {
        Authorization: authHeader,
        Accept: 'application/json',
        'Content-Type': 'application/json'
      }
    });
  }

  private async request<T>(operation: string, run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (error) {
      throw servicenowApiError(error, operation);
    }
  }

  // ---- Table API (generic CRUD) ----

  async listIncidentCreationPage(query: string, offset: number, limit: number) {
    const response = await this.request('query incident creations', () =>
      this.axios.get('/api/now/v2/table/incident', {
        params: {
          sysparm_query: query,
          sysparm_fields: 'sys_id,sys_created_on,number,short_description',
          sysparm_display_value: 'false',
          sysparm_suppress_pagination_header: 'false',
          sysparm_offset: offset,
          sysparm_limit: limit
        }
      })
    );
    return {
      records: response.data?.result as unknown,
      hasNext: /;\s*rel="?next"?(?:[,;\s]|$)/i.test(String(response.headers?.link ?? ''))
    };
  }

  async getRecords(
    tableName: string,
    options?: {
      query?: string;
      fields?: string[];
      limit?: number;
      offset?: number;
      orderBy?: string;
      orderDirection?: 'asc' | 'desc';
      displayValue?: 'true' | 'false' | 'all';
    }
  ): Promise<PaginatedResult> {
    let params: Record<string, any> = {};

    if (options?.query) params.sysparm_query = options.query;
    if (options?.fields && options.fields.length > 0)
      params.sysparm_fields = options.fields.join(',');
    if (options?.limit) params.sysparm_limit = options.limit;
    if (options?.offset) params.sysparm_offset = options.offset;
    if (options?.displayValue) params.sysparm_display_value = options.displayValue;

    if (options?.orderBy) {
      let direction = options?.orderDirection === 'desc' ? 'DESC' : '';
      let orderQuery = direction
        ? `ORDERBYDESC${queryValue(options.orderBy, 'order by field')}`
        : `ORDERBY${queryValue(options.orderBy, 'order by field')}`;
      params.sysparm_query = params.sysparm_query
        ? `${params.sysparm_query}^${orderQuery}`
        : orderQuery;
    }

    let response = await this.request('query records', () =>
      this.axios.get(`/api/now/table/${safeSegment(tableName, 'table name')}`, {
        params
      })
    );

    let totalCount: number | undefined;
    let totalHeader = response.headers?.['x-total-count'];
    if (totalHeader) {
      totalCount = Number.parseInt(totalHeader, 10);
    }

    return {
      records: response.data?.result || [],
      totalCount
    };
  }

  async getRecord(
    tableName: string,
    recordId: string,
    options?: {
      fields?: string[];
      displayValue?: 'true' | 'false' | 'all';
    }
  ): Promise<TableRecord> {
    let params: Record<string, any> = {};

    if (options?.fields && options.fields.length > 0)
      params.sysparm_fields = options.fields.join(',');
    if (options?.displayValue) params.sysparm_display_value = options.displayValue;

    let response = await this.request('get record', () =>
      this.axios.get(
        `/api/now/table/${safeSegment(tableName, 'table name')}/${safeSegment(recordId, 'record ID')}`,
        {
          params
        }
      )
    );

    return response.data?.result;
  }

  async createRecord(
    tableName: string,
    fields: Record<string, any>,
    options?: {
      displayValue?: 'true' | 'false' | 'all';
    }
  ): Promise<TableRecord> {
    let params: Record<string, any> = {};
    if (options?.displayValue) params.sysparm_display_value = options.displayValue;

    let response = await this.request('create record', () =>
      this.axios.post(`/api/now/table/${safeSegment(tableName, 'table name')}`, fields, {
        params
      })
    );

    return response.data?.result;
  }

  async updateRecord(
    tableName: string,
    recordId: string,
    fields: Record<string, any>,
    options?: {
      displayValue?: 'true' | 'false' | 'all';
    }
  ): Promise<TableRecord> {
    let params: Record<string, any> = {};
    if (options?.displayValue) params.sysparm_display_value = options.displayValue;

    let response = await this.request('update record', () =>
      this.axios.patch(
        `/api/now/table/${safeSegment(tableName, 'table name')}/${safeSegment(recordId, 'record ID')}`,
        fields,
        {
          params
        }
      )
    );

    return response.data?.result;
  }

  async deleteRecord(tableName: string, recordId: string): Promise<void> {
    await this.request('delete record', () =>
      this.axios.delete(
        `/api/now/table/${safeSegment(tableName, 'table name')}/${safeSegment(recordId, 'record ID')}`
      )
    );
  }

  // ---- CMDB ----

  async getCmdbInstances(
    className: string,
    options?: {
      query?: string;
      limit?: number;
      offset?: number;
    }
  ): Promise<PaginatedResult> {
    let params: Record<string, any> = {};
    if (options?.query) params.sysparm_query = options.query;
    if (options?.limit) params.sysparm_limit = options.limit;
    if (options?.offset) params.sysparm_offset = options.offset;

    let response = await this.request('query CMDB instances', () =>
      this.axios.get(`/api/now/cmdb/instance/${safeSegment(className, 'CMDB class name')}`, {
        params
      })
    );

    return {
      records: response.data?.result || []
    };
  }

  async getCmdbInstance(className: string, recordId: string): Promise<TableRecord> {
    let response = await this.request('get CMDB instance', () =>
      this.axios.get(
        `/api/now/cmdb/instance/${safeSegment(className, 'CMDB class name')}/${safeSegment(recordId, 'record ID')}`
      )
    );
    return response.data?.result;
  }

  async createCmdbInstance(
    className: string,
    attributes: Record<string, any>
  ): Promise<TableRecord> {
    let response = await this.request('create CMDB instance', () =>
      this.axios.post(`/api/now/cmdb/instance/${safeSegment(className, 'CMDB class name')}`, {
        attributes
      })
    );
    return response.data?.result;
  }

  async updateCmdbInstance(
    className: string,
    recordId: string,
    attributes: Record<string, any>
  ): Promise<TableRecord> {
    let response = await this.request('update CMDB instance', () =>
      this.axios.put(
        `/api/now/cmdb/instance/${safeSegment(className, 'CMDB class name')}/${safeSegment(recordId, 'record ID')}`,
        {
          attributes
        }
      )
    );
    return response.data?.result;
  }

  // ---- Service Catalog ----

  async getCatalogItems(options?: {
    query?: string;
    limit?: number;
    offset?: number;
    catalogId?: string;
    categoryId?: string;
  }): Promise<TableRecord[]> {
    let params: Record<string, any> = {};
    if (options?.limit) params.sysparm_limit = options.limit;
    if (options?.offset) params.sysparm_offset = options.offset;
    if (options?.catalogId) params.sysparm_catalog = options.catalogId;
    if (options?.categoryId) params.sysparm_category = options.categoryId;

    let response = await this.request('list service catalog items', () =>
      this.axios.get('/api/sn_sc/servicecatalog/items', {
        params
      })
    );

    return response.data?.result || [];
  }

  async getCatalogItem(itemId: string): Promise<TableRecord> {
    let response = await this.request('get service catalog item', () =>
      this.axios.get(
        `/api/sn_sc/servicecatalog/items/${safeSegment(itemId, 'catalog item ID')}`
      )
    );
    return response.data?.result;
  }

  async orderCatalogItem(
    itemId: string,
    variables: Record<string, any>
  ): Promise<TableRecord> {
    let response = await this.request('order service catalog item', () =>
      this.axios.post(
        `/api/sn_sc/servicecatalog/items/${safeSegment(itemId, 'catalog item ID')}/order_now`,
        {
          sysparm_quantity: 1,
          variables
        }
      )
    );
    return response.data?.result;
  }

  // ---- Knowledge ----

  async searchKnowledge(options: {
    query: string;
    limit?: number;
    offset?: number;
    knowledgeBaseId?: string;
  }): Promise<TableRecord[]> {
    let params: Record<string, any> = {
      sysparm_query: `short_descriptionLIKE${queryValue(options.query, 'search query')}^ORtextLIKE${options.query}`,
      sysparm_limit: options.limit || 20
    };
    if (options.offset) params.sysparm_offset = options.offset;
    if (options.knowledgeBaseId) {
      params.sysparm_query += `^kb_knowledge_base=${queryValue(options.knowledgeBaseId, 'knowledge base ID')}`;
    }

    let response = await this.request('search knowledge articles', () =>
      this.axios.get('/api/now/table/kb_knowledge', {
        params
      })
    );

    return response.data?.result || [];
  }

  async createKnowledgeArticle(fields: Record<string, any>): Promise<TableRecord> {
    let response = await this.request('create knowledge article', () =>
      this.axios.post('/api/now/table/kb_knowledge', fields)
    );
    return response.data?.result;
  }

  async updateKnowledgeArticle(
    articleId: string,
    fields: Record<string, any>
  ): Promise<TableRecord> {
    let response = await this.request('update knowledge article', () =>
      this.axios.patch(
        `/api/now/table/kb_knowledge/${safeSegment(articleId, 'article ID')}`,
        fields
      )
    );
    return response.data?.result;
  }

  // ---- Attachments ----

  async getAttachments(options: {
    tableName?: string;
    recordId?: string;
    limit?: number;
  }): Promise<AttachmentRecord[]> {
    let params: Record<string, any> = {};
    let queryParts: string[] = [];

    if (options.tableName)
      queryParts.push(`table_name=${queryValue(options.tableName, 'table name')}`);
    if (options.recordId)
      queryParts.push(`table_sys_id=${queryValue(options.recordId, 'record ID')}`);
    if (queryParts.length > 0) params.sysparm_query = queryParts.join('^');
    if (options.limit) params.sysparm_limit = options.limit;

    let response = await this.request('list attachments', () =>
      this.axios.get('/api/now/attachment', {
        params
      })
    );

    return response.data?.result || [];
  }

  async getAttachment(attachmentId: string): Promise<AttachmentRecord> {
    let response = await this.request('get attachment metadata', () =>
      this.axios.get(`/api/now/attachment/${safeSegment(attachmentId, 'attachment ID')}`)
    );

    return response.data?.result;
  }

  async uploadAttachment(
    tableName: string,
    recordId: string,
    fileName: string,
    contentType: string,
    content: string
  ): Promise<AttachmentRecord> {
    let response = await this.request('upload attachment', () =>
      this.axios.post('/api/now/attachment/file', content, {
        params: {
          table_name: tableName,
          table_sys_id: recordId,
          file_name: fileName
        },
        headers: {
          'Content-Type': contentType
        }
      })
    );

    return response.data?.result;
  }

  async downloadAttachment(attachmentId: string): Promise<DownloadedAttachment> {
    let response = await this.request('download attachment', () =>
      this.axios.get(
        `/api/now/attachment/${safeSegment(attachmentId, 'attachment ID')}/file`,
        {
          responseType: 'arraybuffer',
          headers: {
            Accept: '*/*'
          }
        }
      )
    );

    let buffer = Buffer.isBuffer(response.data)
      ? response.data
      : Buffer.from(response.data ?? '');
    let contentLength = response.headers?.['content-length'];
    let parsedContentLength =
      typeof contentLength === 'string' ? Number.parseInt(contentLength, 10) : undefined;
    let contentType = response.headers?.['content-type'];

    return {
      contentBase64: buffer.toString('base64'),
      contentType: typeof contentType === 'string' ? contentType : undefined,
      sizeBytes:
        parsedContentLength !== undefined && !Number.isNaN(parsedContentLength)
          ? parsedContentLength
          : buffer.length
    };
  }

  async deleteAttachment(attachmentId: string): Promise<void> {
    await this.request('delete attachment', () =>
      this.axios.delete(`/api/now/attachment/${safeSegment(attachmentId, 'attachment ID')}`)
    );
  }

  // ---- Import Sets ----

  async createImportSet(
    stagingTableName: string,
    records: Record<string, any>[]
  ): Promise<TableRecord[]> {
    let results: TableRecord[] = [];
    for (let record of records) {
      let response = await this.request('create import set record', () =>
        this.axios.post(
          `/api/now/import/${safeSegment(stagingTableName, 'staging table name')}`,
          record
        )
      );
      if (response.data?.result) {
        results.push(
          ...(Array.isArray(response.data.result)
            ? response.data.result
            : [response.data.result])
        );
      }
    }
    return results;
  }

  // ---- Users and Groups ----

  async getUsers(options?: {
    query?: string;
    limit?: number;
    offset?: number;
    fields?: string[];
  }): Promise<PaginatedResult> {
    return this.getRecords('sys_user', {
      query: options?.query,
      limit: options?.limit,
      offset: options?.offset,
      fields: options?.fields
    });
  }

  async getUser(userId: string, fields?: string[]): Promise<TableRecord> {
    return this.getRecord('sys_user', userId, { fields });
  }

  async createUser(fields: Record<string, any>): Promise<TableRecord> {
    return this.createRecord('sys_user', fields);
  }

  async updateUser(userId: string, fields: Record<string, any>): Promise<TableRecord> {
    return this.updateRecord('sys_user', userId, fields);
  }

  async getGroups(options?: {
    query?: string;
    limit?: number;
    offset?: number;
  }): Promise<PaginatedResult> {
    return this.getRecords('sys_user_group', {
      query: options?.query,
      limit: options?.limit,
      offset: options?.offset
    });
  }

  async getGroupMembers(groupId: string): Promise<TableRecord[]> {
    let result = await this.getRecords('sys_user_grmember', {
      query: `group=${queryValue(groupId, 'group ID')}`,
      displayValue: 'true'
    });
    return result.records;
  }

  async addGroupMember(groupId: string, userId: string): Promise<TableRecord> {
    return this.createRecord('sys_user_grmember', {
      group: groupId,
      user: userId
    });
  }

  async removeGroupMember(membershipId: string): Promise<void> {
    await this.deleteRecord('sys_user_grmember', membershipId);
  }
}
