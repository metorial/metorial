import { encodeMicrosoftGraphSiteId } from '@slates/oauth-microsoft';
import { createApiServiceError, createAxios } from 'slates';

let XLSX_MIME_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

let collectErrorMessages = (error: unknown): string[] => {
  let seen = new Set<unknown>();
  let messages = new Set<string>();

  let visit = (value: unknown) => {
    if (value == null || seen.has(value)) {
      return;
    }

    if (typeof value === 'object') {
      seen.add(value);
    }

    if (typeof value === 'string') {
      messages.add(value.toLowerCase());
      return;
    }

    if (typeof value !== 'object') {
      return;
    }

    let record = value as Record<string, unknown>;
    for (let key of ['message', 'detail', 'description']) {
      if (typeof record[key] === 'string') {
        messages.add(String(record[key]).toLowerCase());
      }
    }

    visit(record.data);
    visit(record.error);
    visit(record.response);
    visit(record.cause);
    visit(record.upstream);
  };

  visit(error);

  return Array.from(messages);
};

let isUnsupportedOperationError = (error: unknown) =>
  collectErrorMessages(error).some(message => message.includes('operation not supported'));

export interface ExcelClientConfig {
  token: string;
  driveId?: string;
  siteId?: string;
  sessionId?: string;
}

let GRAPH_ORIGIN = 'https://graph.microsoft.com';
let GRAPH_BASE_PATH = '/v1.0';

let invalidInput = (message: string, reason: string) =>
  createApiServiceError(message, { reason: `excel_online_${reason}` });

let hasControlChars = (value: string) => {
  for (let i = 0; i < value.length; i++) {
    let code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
};

let isUnsafeSegment = (value: string, allowSlash = false) =>
  typeof value !== 'string' ||
  value === '' ||
  value === '.' ||
  value === '..' ||
  (!allowSlash && value.includes('/')) ||
  value.includes('\\') ||
  hasControlChars(value);

let safeSegment = (value: string, options: { allowSlash?: boolean } = {}) => {
  if (isUnsafeSegment(value, options.allowSlash)) {
    throw invalidInput('Invalid path segment.', 'invalid_path_segment');
  }
  return encodeURIComponent(value);
};

let safeODataParam = (value: string) => {
  if (isUnsafeSegment(value)) {
    throw invalidInput('Invalid parameter value.', 'invalid_path_segment');
  }
  return encodeURIComponent(value.replace(/'/g, "''"));
};

// Only follow pagination/delta links on Microsoft Graph; returns a path relative to the base URL.
let toRelativeGraphPath = (link: string) => {
  let parsed: URL;
  try {
    parsed = new URL(link, `${GRAPH_ORIGIN}${GRAPH_BASE_PATH}/`);
  } catch {
    throw invalidInput('Microsoft Graph returned an invalid link.', 'invalid_link');
  }
  if (
    parsed.origin !== GRAPH_ORIGIN ||
    parsed.username ||
    parsed.password ||
    parsed.hash ||
    !parsed.pathname.startsWith(`${GRAPH_BASE_PATH}/`)
  ) {
    throw invalidInput(
      'Refusing to follow a link outside of Microsoft Graph.',
      'invalid_link'
    );
  }
  return parsed.pathname.slice(GRAPH_BASE_PATH.length) + parsed.search;
};

export class ExcelClient {
  private axios;
  private token: string;
  private driveId?: string;
  private siteId?: string;
  private sessionId?: string;

  constructor(config: ExcelClientConfig) {
    this.token = config.token;
    this.driveId = config.driveId;
    this.siteId = config.siteId;
    this.sessionId = config.sessionId;
    this.axios = createAxios({
      baseURL: 'https://graph.microsoft.com/v1.0',
      allowAbsoluteUrls: false
    });
  }

  private get headers(): Record<string, string> {
    let h: Record<string, string> = {
      Authorization: `Bearer ${this.token}`,
      'Content-Type': 'application/json'
    };
    if (this.sessionId) {
      h['workbook-session-id'] = this.sessionId;
    }
    return h;
  }

  private itemPath(workbookItemId: string): string {
    if (this.siteId && this.driveId) {
      return `/sites/${encodeMicrosoftGraphSiteId(this.siteId)}/drives/${safeSegment(this.driveId)}/items/${safeSegment(workbookItemId)}`;
    }
    if (this.siteId) {
      return `/sites/${encodeMicrosoftGraphSiteId(this.siteId)}/drive/items/${safeSegment(workbookItemId)}`;
    }
    if (this.driveId) {
      return `/drives/${safeSegment(this.driveId)}/items/${safeSegment(workbookItemId)}`;
    }
    return `/me/drive/items/${safeSegment(workbookItemId)}`;
  }

  private workbookPath(workbookItemId: string): string {
    return `${this.itemPath(workbookItemId)}/workbook`;
  }

  private drivePath(): string {
    if (this.siteId && this.driveId) {
      return `/sites/${encodeMicrosoftGraphSiteId(this.siteId)}/drives/${safeSegment(this.driveId)}`;
    }
    if (this.siteId) {
      return `/sites/${encodeMicrosoftGraphSiteId(this.siteId)}/drive`;
    }
    if (this.driveId) {
      return `/drives/${safeSegment(this.driveId)}`;
    }
    return `/me/drive`;
  }

  // ─── Session Management ────────────────────────────────────────────

  async createSession(workbookItemId: string, persistChanges: boolean): Promise<any> {
    let response = await this.axios.post(
      `${this.workbookPath(workbookItemId)}/createSession`,
      { persistChanges },
      { headers: this.headers }
    );
    return response.data;
  }

  async closeSession(workbookItemId: string, sessionId: string): Promise<void> {
    await this.axios.post(
      `${this.workbookPath(workbookItemId)}/closeSession`,
      {},
      {
        headers: {
          ...this.headers,
          'workbook-session-id': sessionId
        }
      }
    );
  }

  async refreshSession(workbookItemId: string, sessionId: string): Promise<void> {
    await this.axios.post(
      `${this.workbookPath(workbookItemId)}/refreshSession`,
      {},
      {
        headers: {
          ...this.headers,
          'workbook-session-id': sessionId
        }
      }
    );
  }

  // ─── Worksheet Management ──────────────────────────────────────────

  async listWorksheets(workbookItemId: string): Promise<any[]> {
    let response = await this.axios.get(`${this.workbookPath(workbookItemId)}/worksheets`, {
      headers: this.headers
    });
    return response.data.value;
  }

  async getWorksheet(workbookItemId: string, worksheetIdOrName: string): Promise<any> {
    let response = await this.axios.get(
      `${this.workbookPath(workbookItemId)}/worksheets/${safeSegment(worksheetIdOrName)}`,
      { headers: this.headers }
    );
    return response.data;
  }

  async addWorksheet(workbookItemId: string, name?: string): Promise<any> {
    let response = await this.axios.post(
      `${this.workbookPath(workbookItemId)}/worksheets/add`,
      { name },
      { headers: this.headers }
    );
    return response.data;
  }

  async updateWorksheet(
    workbookItemId: string,
    worksheetIdOrName: string,
    properties: { name?: string; position?: number; visibility?: string }
  ): Promise<any> {
    let response = await this.axios.patch(
      `${this.workbookPath(workbookItemId)}/worksheets/${safeSegment(worksheetIdOrName)}`,
      properties,
      { headers: this.headers }
    );
    return response.data;
  }

  async deleteWorksheet(workbookItemId: string, worksheetIdOrName: string): Promise<void> {
    await this.axios.delete(
      `${this.workbookPath(workbookItemId)}/worksheets/${safeSegment(worksheetIdOrName)}`,
      { headers: this.headers }
    );
  }

  // ─── Range Operations ──────────────────────────────────────────────

  async getRange(
    workbookItemId: string,
    worksheetIdOrName: string,
    address: string
  ): Promise<any> {
    let response = await this.axios.get(
      `${this.workbookPath(workbookItemId)}/worksheets/${safeSegment(worksheetIdOrName)}/range(address='${safeODataParam(address)}')`,
      { headers: this.headers }
    );
    return response.data;
  }

  async getUsedRange(
    workbookItemId: string,
    worksheetIdOrName: string,
    valuesOnly?: boolean
  ): Promise<any> {
    let url = `${this.workbookPath(workbookItemId)}/worksheets/${safeSegment(worksheetIdOrName)}/usedRange`;
    if (valuesOnly) {
      url += `(valuesOnly=true)`;
    }
    let response = await this.axios.get(url, { headers: this.headers });
    return response.data;
  }

  async updateRange(
    workbookItemId: string,
    worksheetIdOrName: string,
    address: string,
    data: { values?: any[][]; formulas?: any[][]; numberFormat?: any[][] }
  ): Promise<any> {
    let response = await this.axios.patch(
      `${this.workbookPath(workbookItemId)}/worksheets/${safeSegment(worksheetIdOrName)}/range(address='${safeODataParam(address)}')`,
      data,
      { headers: this.headers }
    );
    return response.data;
  }

  async clearRange(
    workbookItemId: string,
    worksheetIdOrName: string,
    address: string,
    applyTo?: string
  ): Promise<void> {
    await this.axios.post(
      `${this.workbookPath(workbookItemId)}/worksheets/${safeSegment(worksheetIdOrName)}/range(address='${safeODataParam(address)}')/clear`,
      { applyTo: applyTo || 'All' },
      { headers: this.headers }
    );
  }

  async sortRange(
    workbookItemId: string,
    worksheetIdOrName: string,
    address: string,
    fields: Array<{ key: number; sortOn?: string; ascending?: boolean }>
  ): Promise<void> {
    await this.axios.post(
      `${this.workbookPath(workbookItemId)}/worksheets/${safeSegment(worksheetIdOrName)}/range(address='${safeODataParam(address)}')/sort/apply`,
      {
        fields,
        matchCase: false,
        hasHeaders: false,
        orientation: 'Rows',
        method: 'PinYin'
      },
      { headers: this.headers }
    );
  }

  // ─── Table Management ──────────────────────────────────────────────

  async listTables(workbookItemId: string, worksheetIdOrName?: string): Promise<any[]> {
    let url = worksheetIdOrName
      ? `${this.workbookPath(workbookItemId)}/worksheets/${safeSegment(worksheetIdOrName)}/tables`
      : `${this.workbookPath(workbookItemId)}/tables`;
    let response = await this.axios.get(url, { headers: this.headers });
    return response.data.value;
  }

  async getTable(workbookItemId: string, tableIdOrName: string): Promise<any> {
    let response = await this.axios.get(
      `${this.workbookPath(workbookItemId)}/tables/${safeSegment(tableIdOrName)}`,
      { headers: this.headers }
    );
    return response.data;
  }

  async createTable(
    workbookItemId: string,
    worksheetIdOrName: string,
    address: string,
    hasHeaders: boolean
  ): Promise<any> {
    let normalizedAddress = address.includes('!')
      ? address
      : `${worksheetIdOrName}!${address}`;
    let response = await this.axios.post(
      `${this.workbookPath(workbookItemId)}/worksheets/${safeSegment(worksheetIdOrName)}/tables/add`,
      { address: normalizedAddress, hasHeaders },
      { headers: this.headers }
    );
    return response.data;
  }

  async updateTable(
    workbookItemId: string,
    tableIdOrName: string,
    properties: { name?: string; showHeaders?: boolean; showTotals?: boolean; style?: string }
  ): Promise<any> {
    let response = await this.axios.patch(
      `${this.workbookPath(workbookItemId)}/tables/${safeSegment(tableIdOrName)}`,
      properties,
      { headers: this.headers }
    );
    return response.data;
  }

  async deleteTable(workbookItemId: string, tableIdOrName: string): Promise<void> {
    await this.axios.delete(
      `${this.workbookPath(workbookItemId)}/tables/${safeSegment(tableIdOrName)}`,
      { headers: this.headers }
    );
  }

  async convertTableToRange(workbookItemId: string, tableIdOrName: string): Promise<any> {
    let response = await this.axios.post(
      `${this.workbookPath(workbookItemId)}/tables/${safeSegment(tableIdOrName)}/convertToRange`,
      {},
      { headers: this.headers }
    );
    return response.data;
  }

  async getTableRows(
    workbookItemId: string,
    tableIdOrName: string,
    top?: number,
    skip?: number
  ): Promise<any> {
    let url = `${this.workbookPath(workbookItemId)}/tables/${safeSegment(tableIdOrName)}/rows`;
    let params: string[] = [];
    if (top !== undefined) params.push(`$top=${top}`);
    if (skip !== undefined) params.push(`$skip=${skip}`);
    if (params.length > 0) url += `?${params.join('&')}`;
    let response = await this.axios.get(url, { headers: this.headers });
    return response.data;
  }

  async addTableRows(
    workbookItemId: string,
    tableIdOrName: string,
    values: any[][],
    index?: number
  ): Promise<any> {
    let response = await this.axios.post(
      `${this.workbookPath(workbookItemId)}/tables/${safeSegment(tableIdOrName)}/rows/add`,
      { values, index },
      { headers: this.headers }
    );
    return response.data;
  }

  async deleteTableRow(
    workbookItemId: string,
    tableIdOrName: string,
    rowIndex: number
  ): Promise<void> {
    await this.axios.delete(
      `${this.workbookPath(workbookItemId)}/tables/${safeSegment(tableIdOrName)}/rows/itemAt(index=${rowIndex})`,
      { headers: this.headers }
    );
  }

  async getTableColumns(workbookItemId: string, tableIdOrName: string): Promise<any[]> {
    let response = await this.axios.get(
      `${this.workbookPath(workbookItemId)}/tables/${safeSegment(tableIdOrName)}/columns`,
      { headers: this.headers }
    );
    return response.data.value;
  }

  async addTableColumn(
    workbookItemId: string,
    tableIdOrName: string,
    name: string,
    values?: any[][],
    index?: number
  ): Promise<any> {
    let response = await this.axios.post(
      `${this.workbookPath(workbookItemId)}/tables/${safeSegment(tableIdOrName)}/columns`,
      { name, values, index },
      { headers: this.headers }
    );
    return response.data;
  }

  async deleteTableColumn(
    workbookItemId: string,
    tableIdOrName: string,
    columnIdOrName: string
  ): Promise<void> {
    await this.axios.delete(
      `${this.workbookPath(workbookItemId)}/tables/${safeSegment(tableIdOrName)}/columns/${safeSegment(columnIdOrName, { allowSlash: true })}`,
      { headers: this.headers }
    );
  }

  async applyTableSort(
    workbookItemId: string,
    tableIdOrName: string,
    fields: Array<{ key: number; sortOn?: string; ascending?: boolean }>
  ): Promise<void> {
    await this.axios.post(
      `${this.workbookPath(workbookItemId)}/tables/${safeSegment(tableIdOrName)}/sort/apply`,
      { fields },
      { headers: this.headers }
    );
  }

  async clearTableSort(workbookItemId: string, tableIdOrName: string): Promise<void> {
    await this.axios.post(
      `${this.workbookPath(workbookItemId)}/tables/${safeSegment(tableIdOrName)}/sort/clear`,
      {},
      { headers: this.headers }
    );
  }

  async applyTableFilter(
    workbookItemId: string,
    tableIdOrName: string,
    columnIndex: number,
    criteria: any
  ): Promise<void> {
    let columns = await this.getTableColumns(workbookItemId, tableIdOrName);
    let column = columns[columnIndex];
    if (!column) throw new Error(`Column at index ${columnIndex} not found`);

    await this.axios.post(
      `${this.workbookPath(workbookItemId)}/tables/${safeSegment(tableIdOrName)}/columns/${safeSegment(column.id)}/filter/apply`,
      { criteria },
      { headers: this.headers }
    );
  }

  async clearTableFilters(workbookItemId: string, tableIdOrName: string): Promise<void> {
    await this.axios.post(
      `${this.workbookPath(workbookItemId)}/tables/${safeSegment(tableIdOrName)}/clearFilters`,
      {},
      { headers: this.headers }
    );
  }

  async getTableDataRange(workbookItemId: string, tableIdOrName: string): Promise<any> {
    let response = await this.axios.get(
      `${this.workbookPath(workbookItemId)}/tables/${safeSegment(tableIdOrName)}/dataBodyRange`,
      { headers: this.headers }
    );
    return response.data;
  }

  async getTableHeaderRange(workbookItemId: string, tableIdOrName: string): Promise<any> {
    let response = await this.axios.get(
      `${this.workbookPath(workbookItemId)}/tables/${safeSegment(tableIdOrName)}/headerRowRange`,
      { headers: this.headers }
    );
    return response.data;
  }

  // ─── Chart Operations ──────────────────────────────────────────────

  async listCharts(workbookItemId: string, worksheetIdOrName: string): Promise<any[]> {
    let response = await this.axios.get(
      `${this.workbookPath(workbookItemId)}/worksheets/${safeSegment(worksheetIdOrName)}/charts`,
      { headers: this.headers }
    );
    return response.data.value;
  }

  async getChart(
    workbookItemId: string,
    worksheetIdOrName: string,
    chartName: string
  ): Promise<any> {
    let response = await this.axios.get(
      `${this.workbookPath(workbookItemId)}/worksheets/${safeSegment(worksheetIdOrName)}/charts/${safeSegment(chartName)}`,
      { headers: this.headers }
    );
    return response.data;
  }

  async createChart(
    workbookItemId: string,
    worksheetIdOrName: string,
    chartType: string,
    sourceDataRange: string,
    seriesBy: string
  ): Promise<any> {
    let response = await this.axios.post(
      `${this.workbookPath(workbookItemId)}/worksheets/${safeSegment(worksheetIdOrName)}/charts/add`,
      { type: chartType, sourceData: sourceDataRange, seriesBy },
      { headers: this.headers }
    );
    return response.data;
  }

  async updateChart(
    workbookItemId: string,
    worksheetIdOrName: string,
    chartName: string,
    properties: { name?: string; top?: number; left?: number; width?: number; height?: number }
  ): Promise<any> {
    let response = await this.axios.patch(
      `${this.workbookPath(workbookItemId)}/worksheets/${safeSegment(worksheetIdOrName)}/charts/${safeSegment(chartName)}`,
      properties,
      { headers: this.headers }
    );
    return response.data;
  }

  async deleteChart(
    workbookItemId: string,
    worksheetIdOrName: string,
    chartName: string
  ): Promise<void> {
    await this.axios.delete(
      `${this.workbookPath(workbookItemId)}/worksheets/${safeSegment(worksheetIdOrName)}/charts/${safeSegment(chartName)}`,
      { headers: this.headers }
    );
  }

  async getChartImage(
    workbookItemId: string,
    worksheetIdOrName: string,
    chartName: string,
    width?: number,
    height?: number,
    fittingMode?: string
  ): Promise<string> {
    let params: string[] = [];
    if (width !== undefined) {
      if (!Number.isFinite(width) || width <= 0)
        throw invalidInput('Invalid chart image width.', 'invalid_chart_image_size');
      params.push(`width=${width}`);
    }
    if (height !== undefined) {
      if (!Number.isFinite(height) || height <= 0)
        throw invalidInput('Invalid chart image height.', 'invalid_chart_image_size');
      params.push(`height=${height}`);
    }
    if (fittingMode) {
      if (!['Fit', 'FitAndCenter', 'Fill'].includes(fittingMode)) {
        throw invalidInput('Invalid fitting mode.', 'invalid_fitting_mode');
      }
      params.push(`fittingMode='${fittingMode}'`);
    }

    let url = `${this.workbookPath(workbookItemId)}/worksheets/${safeSegment(worksheetIdOrName)}/charts/${safeSegment(chartName)}/image`;
    if (params.length > 0) url += `(${params.join(',')})`;

    let response = await this.axios.get(url, { headers: this.headers });
    return response.data.value;
  }

  async setChartSourceData(
    workbookItemId: string,
    worksheetIdOrName: string,
    chartName: string,
    sourceData: string,
    seriesBy?: string
  ): Promise<void> {
    await this.axios.post(
      `${this.workbookPath(workbookItemId)}/worksheets/${safeSegment(worksheetIdOrName)}/charts/${safeSegment(chartName)}/setData`,
      { sourceData, seriesBy: seriesBy || 'Auto' },
      { headers: this.headers }
    );
  }

  // ─── Named Items ───────────────────────────────────────────────────

  async listNamedItems(workbookItemId: string, worksheetIdOrName?: string): Promise<any[]> {
    let url = worksheetIdOrName
      ? `${this.workbookPath(workbookItemId)}/worksheets/${safeSegment(worksheetIdOrName)}/names`
      : `${this.workbookPath(workbookItemId)}/names`;
    let response = await this.axios.get(url, { headers: this.headers });
    return response.data.value;
  }

  async getNamedItem(workbookItemId: string, name: string): Promise<any> {
    let response = await this.axios.get(
      `${this.workbookPath(workbookItemId)}/names/${safeSegment(name)}`,
      { headers: this.headers }
    );
    return response.data;
  }

  async getNamedItemRange(workbookItemId: string, name: string): Promise<any> {
    let response = await this.axios.get(
      `${this.workbookPath(workbookItemId)}/names/${safeSegment(name)}/range`,
      { headers: this.headers }
    );
    return response.data;
  }

  async addNamedItem(
    workbookItemId: string,
    name: string,
    reference: string,
    comment?: string,
    worksheetIdOrName?: string
  ): Promise<any> {
    let url = worksheetIdOrName
      ? `${this.workbookPath(workbookItemId)}/worksheets/${safeSegment(worksheetIdOrName)}/names/add`
      : `${this.workbookPath(workbookItemId)}/names/add`;
    let response = await this.axios.post(
      url,
      { name, reference, comment },
      { headers: this.headers }
    );
    return response.data;
  }

  // ─── Workbook Functions ────────────────────────────────────────────

  async invokeFunction(
    workbookItemId: string,
    functionName: string,
    params: any[]
  ): Promise<any> {
    let response = await this.axios.post(
      `${this.workbookPath(workbookItemId)}/functions/${safeSegment(functionName)}`,
      { values: params },
      { headers: this.headers }
    );
    return response.data;
  }

  // ─── Drive / File Operations ───────────────────────────────────────

  async searchFiles(query: string): Promise<any[]> {
    try {
      let response = await this.axios.get(
        `${this.drivePath()}/root/search(q='${encodeURIComponent(query.replace(/'/g, "''"))}')`,
        { headers: this.headers }
      );
      return response.data.value;
    } catch (error) {
      if (!isUnsupportedOperationError(error)) {
        throw error;
      }

      let items: any[] = [];
      let page = await this.getDelta();

      while (page) {
        if (Array.isArray(page.value)) {
          items.push(...page.value);
        }

        let nextLink =
          typeof page['@odata.nextLink'] === 'string'
            ? page['@odata.nextLink']
            : typeof page.nextLink === 'string'
              ? page.nextLink
              : undefined;
        if (!nextLink) {
          break;
        }

        page = await this.getDelta(undefined, nextLink);
      }

      let normalizedQuery = query.toLowerCase();
      return items.filter(
        item =>
          !item?.deleted &&
          typeof item?.name === 'string' &&
          item.name.toLowerCase().includes(normalizedQuery)
      );
    }
  }

  async getFileMetadata(itemId: string): Promise<any> {
    let response = await this.axios.get(`${this.itemPath(itemId)}`, { headers: this.headers });
    return response.data;
  }

  async listChildren(folderId?: string): Promise<any[]> {
    let url = folderId
      ? `${this.drivePath()}/items/${safeSegment(folderId)}/children`
      : `${this.drivePath()}/root/children`;
    let params = {
      $filter: `file/mimeType eq '${XLSX_MIME_TYPE}'`
    };

    try {
      let response = await this.axios.get(url, {
        headers: this.headers,
        params
      });
      return response.data.value;
    } catch (error) {
      if (!isUnsupportedOperationError(error)) {
        throw error;
      }

      let response = await this.axios.get(url, {
        headers: this.headers
      });
      let children: any[] = Array.isArray(response.data.value) ? response.data.value : [];

      return children.filter(
        item =>
          item?.file?.mimeType === XLSX_MIME_TYPE ||
          (typeof item?.name === 'string' && item.name.toLowerCase().endsWith('.xlsx'))
      );
    }
  }

  // ─── Subscriptions (for triggers) ──────────────────────────────────

  async createSubscription(
    resource: string,
    changeType: string,
    notificationUrl: string,
    expirationDateTime: string,
    clientState?: string
  ): Promise<any> {
    let response = await this.axios.post(
      '/subscriptions',
      {
        changeType,
        notificationUrl,
        resource,
        expirationDateTime,
        clientState
      },
      { headers: this.headers }
    );
    return response.data;
  }

  async deleteSubscription(subscriptionId: string): Promise<void> {
    await this.axios.delete(`/subscriptions/${safeSegment(subscriptionId)}`, {
      headers: this.headers
    });
  }

  async renewSubscription(subscriptionId: string, expirationDateTime: string): Promise<any> {
    let response = await this.axios.patch(
      `/subscriptions/${safeSegment(subscriptionId)}`,
      { expirationDateTime },
      { headers: this.headers }
    );
    return response.data;
  }

  async getDelta(driveId?: string, token?: string): Promise<any> {
    let url: string;
    if (token) {
      if (/^https?:\/\//i.test(token)) {
        url = toRelativeGraphPath(token);
      } else if (token.startsWith('/') && !token.startsWith('//') && !token.includes('\\')) {
        url = toRelativeGraphPath(
          token.startsWith(`${GRAPH_BASE_PATH}/`) ? token : `${GRAPH_BASE_PATH}${token}`
        );
      } else {
        throw invalidInput('Invalid delta link.', 'invalid_link');
      }
    } else if (driveId) {
      url = `/drives/${safeSegment(driveId)}/root/delta`;
    } else {
      url = `${this.drivePath()}/root/delta`;
    }

    let response = await this.axios.get(url, { headers: this.headers });
    return response.data;
  }
}
