import { buildApiServiceError, createApiServiceError, createAuthenticatedAxios } from 'slates';
import { safeSegment } from '../../../lib/safe-segment';

export let ZOHO_INVOICE_API_ORIGINS = {
  us: 'https://www.zohoapis.com',
  eu: 'https://www.zohoapis.eu',
  in: 'https://www.zohoapis.in',
  au: 'https://www.zohoapis.com.au',
  jp: 'https://www.zohoapis.jp',
  ca: 'https://www.zohoapis.ca',
  sa: 'https://www.zohoapis.sa'
} as const;

let zohoInvoiceApiOriginSet = new Set<string>(Object.values(ZOHO_INVOICE_API_ORIGINS));

type ZohoInvoiceClientConfig = {
  token: string;
  organizationId?: string;
  apiDomain: string;
};

let requireZohoInvoiceClientConfig = (config: ZohoInvoiceClientConfig) => {
  if (typeof config?.token !== 'string' || !config.token) {
    throw createApiServiceError(
      'Zoho Invoice authentication state is missing an access token. Reconnect the account.'
    );
  }
  if (typeof config.apiDomain !== 'string' || !zohoInvoiceApiOriginSet.has(config.apiDomain)) {
    throw createApiServiceError(
      'Zoho Invoice authentication state has an invalid API domain. Reconnect the account.'
    );
  }

  return config;
};

const normalizeResponse = (value: any): any => {
  if (Array.isArray(value)) return value.map(normalizeResponse);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      key,
      typeof item === 'number' && (key.endsWith('_id') || key === 'customfield_id')
        ? String(item)
        : key === 'tax_percentage' &&
            typeof item === 'string' &&
            /^\d+(?:\.\d+)?%?$/.test(item)
          ? Number.parseFloat(item)
          : normalizeResponse(item)
    ])
  );
};

const verifyResponse = (response: any) => {
  if (response.data && typeof response.data.code === 'number' && response.data.code !== 0) {
    throw createApiServiceError(response.data.message || 'Zoho rejected the request.', {
      upstreamCode: response.data.code
    });
  }
  response.data = normalizeResponse(response.data);
  return response;
};

export class Client {
  private token: string;
  private organizationId?: string;
  private apiDomain: string;

  constructor(config: ZohoInvoiceClientConfig) {
    let auth = requireZohoInvoiceClientConfig(config);
    this.token = auth.token;
    this.organizationId = auth.organizationId;
    this.apiDomain = auth.apiDomain;
  }

  private getAxios() {
    const http = createAuthenticatedAxios({
      errorAdapter: error =>
        buildApiServiceError(error, {
          providerLabel: 'Zoho Invoice',
          reason: 'zoho_invoice_api_error'
        }),
      baseURL: `${this.apiDomain}/invoice/v3`,
      allowAbsoluteUrls: false,
      headers: {
        Authorization: `Zoho-oauthtoken ${this.token}`,
        'X-com-zoho-invoice-organizationid': this.organizationId,
        'Content-Type': 'application/json'
      }
    });
    http.interceptors.response.use(verifyResponse);
    return http;
  }

  async listOrganizations() {
    const response = await this.getAxios().get('/organizations');
    return response.data;
  }

  // ─── Invoices ──────────────────────────────────────────

  async createInvoice(data: Record<string, any>): Promise<any> {
    let http = this.getAxios();
    let response = await http.post('/invoices', data);
    return response.data.invoice;
  }

  async getInvoice(invoiceId: string): Promise<any> {
    let http = this.getAxios();
    let response = await http.get(`/invoices/${safeSegment(invoiceId)}`);
    return response.data.invoice;
  }

  async updateInvoice(invoiceId: string, data: Record<string, any>): Promise<any> {
    let http = this.getAxios();
    let response = await http.put(`/invoices/${safeSegment(invoiceId)}`, data);
    return response.data.invoice;
  }

  async deleteInvoice(invoiceId: string): Promise<void> {
    let http = this.getAxios();
    await http.delete(`/invoices/${safeSegment(invoiceId)}`);
  }

  async listInvoices(
    params?: Record<string, any>
  ): Promise<{ invoices: any[]; pageContext: any }> {
    let http = this.getAxios();
    let response = await http.get('/invoices', { params });
    return {
      invoices: response.data.invoices ?? [],
      pageContext: response.data.page_context
    };
  }

  async markInvoiceAsSent(invoiceId: string): Promise<void> {
    let http = this.getAxios();
    await http.post(`/invoices/${safeSegment(invoiceId)}/status/sent`);
  }

  async voidInvoice(invoiceId: string): Promise<void> {
    let http = this.getAxios();
    await http.post(`/invoices/${safeSegment(invoiceId)}/status/void`);
  }

  async markInvoiceAsDraft(invoiceId: string): Promise<void> {
    let http = this.getAxios();
    await http.post(`/invoices/${safeSegment(invoiceId)}/status/draft`);
  }

  async emailInvoice(invoiceId: string, emailData: Record<string, any>): Promise<void> {
    let http = this.getAxios();
    await http.post(`/invoices/${safeSegment(invoiceId)}/email`, emailData);
  }

  async writeOffInvoice(invoiceId: string): Promise<void> {
    let http = this.getAxios();
    await http.post(`/invoices/${safeSegment(invoiceId)}/writeoff`);
  }

  async cancelWriteOff(invoiceId: string): Promise<void> {
    let http = this.getAxios();
    await http.post(`/invoices/${safeSegment(invoiceId)}/writeoff/cancel`);
  }

  async applyCreditsToInvoice(invoiceId: string, data: Record<string, any>): Promise<void> {
    let http = this.getAxios();
    await http.post(`/invoices/${safeSegment(invoiceId)}/credits`, data);
  }

  async listInvoicePayments(invoiceId: string): Promise<any[]> {
    let http = this.getAxios();
    let response = await http.get(`/invoices/${safeSegment(invoiceId)}/payments`);
    return response.data.payments ?? [];
  }

  // ─── Contacts ──────────────────────────────────────────

  async createContact(data: Record<string, any>): Promise<any> {
    let http = this.getAxios();
    let response = await http.post('/contacts', data);
    return response.data.contact;
  }

  async getContact(contactId: string): Promise<any> {
    let http = this.getAxios();
    let response = await http.get(`/contacts/${safeSegment(contactId)}`);
    return response.data.contact;
  }

  async updateContact(contactId: string, data: Record<string, any>): Promise<any> {
    let http = this.getAxios();
    let response = await http.put(`/contacts/${safeSegment(contactId)}`, data);
    return response.data.contact;
  }

  async deleteContact(contactId: string): Promise<void> {
    let http = this.getAxios();
    await http.delete(`/contacts/${safeSegment(contactId)}`);
  }

  async listContacts(
    params?: Record<string, any>
  ): Promise<{ contacts: any[]; pageContext: any }> {
    let http = this.getAxios();
    let response = await http.get('/contacts', { params });
    return {
      contacts: response.data.contacts ?? [],
      pageContext: response.data.page_context
    };
  }

  async markContactActive(contactId: string): Promise<void> {
    let http = this.getAxios();
    await http.post(`/contacts/${safeSegment(contactId)}/active`);
  }

  async markContactInactive(contactId: string): Promise<void> {
    let http = this.getAxios();
    await http.post(`/contacts/${safeSegment(contactId)}/inactive`);
  }

  // ─── Estimates ─────────────────────────────────────────

  async createEstimate(data: Record<string, any>): Promise<any> {
    let http = this.getAxios();
    let response = await http.post('/estimates', data);
    return response.data.estimate;
  }

  async getEstimate(estimateId: string): Promise<any> {
    let http = this.getAxios();
    let response = await http.get(`/estimates/${safeSegment(estimateId)}`);
    return response.data.estimate;
  }

  async updateEstimate(estimateId: string, data: Record<string, any>): Promise<any> {
    let http = this.getAxios();
    let response = await http.put(`/estimates/${safeSegment(estimateId)}`, data);
    return response.data.estimate;
  }

  async deleteEstimate(estimateId: string): Promise<void> {
    let http = this.getAxios();
    await http.delete(`/estimates/${safeSegment(estimateId)}`);
  }

  async listEstimates(
    params?: Record<string, any>
  ): Promise<{ estimates: any[]; pageContext: any }> {
    let http = this.getAxios();
    let response = await http.get('/estimates', { params });
    return {
      estimates: response.data.estimates ?? [],
      pageContext: response.data.page_context
    };
  }

  async markEstimateAsSent(estimateId: string): Promise<void> {
    let http = this.getAxios();
    await http.post(`/estimates/${safeSegment(estimateId)}/status/sent`);
  }

  async markEstimateAsAccepted(estimateId: string): Promise<void> {
    let http = this.getAxios();
    await http.post(`/estimates/${safeSegment(estimateId)}/status/accepted`);
  }

  async markEstimateAsDeclined(estimateId: string): Promise<void> {
    let http = this.getAxios();
    await http.post(`/estimates/${safeSegment(estimateId)}/status/declined`);
  }

  async emailEstimate(estimateId: string, emailData: Record<string, any>): Promise<void> {
    let http = this.getAxios();
    await http.post(`/estimates/${safeSegment(estimateId)}/email`, emailData);
  }

  // ─── Customer Payments ─────────────────────────────────

  async createPayment(data: Record<string, any>): Promise<any> {
    let http = this.getAxios();
    let response = await http.post('/customerpayments', data);
    return response.data.payment;
  }

  async getPayment(paymentId: string): Promise<any> {
    let http = this.getAxios();
    let response = await http.get(`/customerpayments/${safeSegment(paymentId)}`);
    return response.data.payment;
  }

  async updatePayment(paymentId: string, data: Record<string, any>): Promise<any> {
    let http = this.getAxios();
    let response = await http.put(`/customerpayments/${safeSegment(paymentId)}`, data);
    return response.data.payment;
  }

  async deletePayment(paymentId: string): Promise<void> {
    let http = this.getAxios();
    await http.delete(`/customerpayments/${safeSegment(paymentId)}`);
  }

  async listPayments(
    params?: Record<string, any>
  ): Promise<{ payments: any[]; pageContext: any }> {
    let http = this.getAxios();
    let response = await http.get('/customerpayments', { params });
    return {
      payments: response.data.customerpayments ?? response.data.payments ?? [],
      pageContext: response.data.page_context
    };
  }

  // ─── Credit Notes ──────────────────────────────────────

  async createCreditNote(data: Record<string, any>): Promise<any> {
    let http = this.getAxios();
    let response = await http.post('/creditnotes', data);
    return response.data.creditnote;
  }

  async getCreditNote(creditNoteId: string): Promise<any> {
    let http = this.getAxios();
    let response = await http.get(`/creditnotes/${safeSegment(creditNoteId)}`);
    return response.data.creditnote;
  }

  async updateCreditNote(creditNoteId: string, data: Record<string, any>): Promise<any> {
    let http = this.getAxios();
    let response = await http.put(`/creditnotes/${safeSegment(creditNoteId)}`, data);
    return response.data.creditnote;
  }

  async deleteCreditNote(creditNoteId: string): Promise<void> {
    let http = this.getAxios();
    await http.delete(`/creditnotes/${safeSegment(creditNoteId)}`);
  }

  async listCreditNotes(
    params?: Record<string, any>
  ): Promise<{ creditNotes: any[]; pageContext: any }> {
    let http = this.getAxios();
    let response = await http.get('/creditnotes', { params });
    return {
      creditNotes: response.data.creditnotes ?? [],
      pageContext: response.data.page_context
    };
  }

  async voidCreditNote(creditNoteId: string): Promise<void> {
    let http = this.getAxios();
    await http.post(`/creditnotes/${safeSegment(creditNoteId)}/status/void`);
  }

  async openCreditNote(creditNoteId: string): Promise<void> {
    let http = this.getAxios();
    await http.post(`/creditnotes/${safeSegment(creditNoteId)}/status/open`);
  }

  async applyCreditToInvoice(creditNoteId: string, data: Record<string, any>): Promise<void> {
    let http = this.getAxios();
    await http.post(`/creditnotes/${safeSegment(creditNoteId)}/invoices`, data);
  }

  // ─── Expenses ──────────────────────────────────────────

  async createExpense(data: Record<string, any>): Promise<any> {
    let http = this.getAxios();
    let response = await http.post('/expenses', data);
    return response.data.expense;
  }

  async getExpense(expenseId: string): Promise<any> {
    let http = this.getAxios();
    let response = await http.get(`/expenses/${safeSegment(expenseId)}`);
    return response.data.expense;
  }

  async updateExpense(expenseId: string, data: Record<string, any>): Promise<any> {
    let http = this.getAxios();
    let response = await http.put(`/expenses/${safeSegment(expenseId)}`, data);
    return response.data.expense;
  }

  async deleteExpense(expenseId: string): Promise<void> {
    let http = this.getAxios();
    await http.delete(`/expenses/${safeSegment(expenseId)}`);
  }

  async listExpenses(
    params?: Record<string, any>
  ): Promise<{ expenses: any[]; pageContext: any }> {
    let http = this.getAxios();
    let response = await http.get('/expenses', { params });
    return {
      expenses: response.data.expenses ?? [],
      pageContext: response.data.page_context
    };
  }

  // ─── Items ─────────────────────────────────────────────

  async createItem(data: Record<string, any>): Promise<any> {
    let http = this.getAxios();
    let response = await http.post('/items', data);
    return response.data.item;
  }

  async getItem(itemId: string): Promise<any> {
    let http = this.getAxios();
    let response = await http.get(`/items/${safeSegment(itemId)}`);
    return response.data.item;
  }

  async updateItem(itemId: string, data: Record<string, any>): Promise<any> {
    let http = this.getAxios();
    let response = await http.put(`/items/${safeSegment(itemId)}`, data);
    return response.data.item;
  }

  async deleteItem(itemId: string): Promise<void> {
    let http = this.getAxios();
    await http.delete(`/items/${safeSegment(itemId)}`);
  }

  async listItems(params?: Record<string, any>): Promise<{ items: any[]; pageContext: any }> {
    let http = this.getAxios();
    let response = await http.get('/items', { params });
    return {
      items: response.data.items ?? [],
      pageContext: response.data.page_context
    };
  }

  async markItemActive(itemId: string): Promise<void> {
    let http = this.getAxios();
    await http.post(`/items/${safeSegment(itemId)}/active`);
  }

  async markItemInactive(itemId: string): Promise<void> {
    let http = this.getAxios();
    await http.post(`/items/${safeSegment(itemId)}/inactive`);
  }

  // ─── Projects ──────────────────────────────────────────

  async createProject(data: Record<string, any>): Promise<any> {
    let http = this.getAxios();
    let response = await http.post('/projects', data);
    return response.data.project;
  }

  async getProject(projectId: string): Promise<any> {
    let http = this.getAxios();
    let response = await http.get(`/projects/${safeSegment(projectId)}`);
    return response.data.project;
  }

  async updateProject(projectId: string, data: Record<string, any>): Promise<any> {
    let http = this.getAxios();
    let response = await http.put(`/projects/${safeSegment(projectId)}`, data);
    return response.data.project;
  }

  async deleteProject(projectId: string): Promise<void> {
    let http = this.getAxios();
    await http.delete(`/projects/${safeSegment(projectId)}`);
  }

  async listProjects(
    params?: Record<string, any>
  ): Promise<{ projects: any[]; pageContext: any }> {
    let http = this.getAxios();
    let response = await http.get('/projects', { params });
    return {
      projects: response.data.projects ?? [],
      pageContext: response.data.page_context
    };
  }

  async markProjectActive(projectId: string): Promise<void> {
    let http = this.getAxios();
    await http.post(`/projects/${safeSegment(projectId)}/active`);
  }

  async markProjectInactive(projectId: string): Promise<void> {
    let http = this.getAxios();
    await http.post(`/projects/${safeSegment(projectId)}/inactive`);
  }

  // ─── Project Tasks ─────────────────────────────────────

  async createTask(projectId: string, data: Record<string, any>): Promise<any> {
    let http = this.getAxios();
    let response = await http.post(`/projects/${safeSegment(projectId)}/tasks`, data);
    return response.data.task;
  }

  async getTask(projectId: string, taskId: string): Promise<any> {
    let http = this.getAxios();
    let response = await http.get(
      `/projects/${safeSegment(projectId)}/tasks/${safeSegment(taskId)}`
    );
    return response.data.task;
  }

  async updateTask(
    projectId: string,
    taskId: string,
    data: Record<string, any>
  ): Promise<any> {
    let http = this.getAxios();
    let response = await http.put(
      `/projects/${safeSegment(projectId)}/tasks/${safeSegment(taskId)}`,
      data
    );
    return response.data.task;
  }

  async deleteTask(projectId: string, taskId: string): Promise<void> {
    let http = this.getAxios();
    await http.delete(`/projects/${safeSegment(projectId)}/tasks/${safeSegment(taskId)}`);
  }

  async listTasks(projectId: string, params?: Record<string, any>): Promise<any[]> {
    let http = this.getAxios();
    let response = await http.get(`/projects/${safeSegment(projectId)}/tasks`, { params });
    return response.data.tasks ?? [];
  }

  // ─── Time Entries ──────────────────────────────────────

  async createTimeEntry(data: Record<string, any>): Promise<any> {
    let http = this.getAxios();
    let response = await http.post('/projects/timeentries', data);
    return response.data.time_entry;
  }

  async getTimeEntry(timeEntryId: string): Promise<any> {
    let http = this.getAxios();
    let response = await http.get(`/projects/timeentries/${safeSegment(timeEntryId)}`);
    return response.data.time_entry;
  }

  async updateTimeEntry(timeEntryId: string, data: Record<string, any>): Promise<any> {
    let http = this.getAxios();
    let response = await http.put(`/projects/timeentries/${safeSegment(timeEntryId)}`, data);
    return response.data.time_entry;
  }

  async deleteTimeEntry(timeEntryId: string): Promise<void> {
    let http = this.getAxios();
    await http.delete(`/projects/timeentries/${safeSegment(timeEntryId)}`);
  }

  async listTimeEntries(
    params?: Record<string, any>
  ): Promise<{ timeEntries: any[]; pageContext: any }> {
    let http = this.getAxios();
    let response = await http.get('/projects/timeentries', { params });
    return {
      timeEntries: response.data.time_entries ?? [],
      pageContext: response.data.page_context
    };
  }

  async startTimer(timeEntryId: string): Promise<any> {
    let http = this.getAxios();
    let response = await http.post(
      `/projects/timeentries/${safeSegment(timeEntryId)}/timer/start`
    );
    return response.data.time_entry;
  }

  async stopTimer(): Promise<any> {
    let http = this.getAxios();
    let response = await http.post('/projects/timeentries/timer/stop');
    return response.data.time_entry;
  }

  // ─── Recurring Invoices ────────────────────────────────

  async createRecurringInvoice(data: Record<string, any>): Promise<any> {
    let http = this.getAxios();
    let response = await http.post('/recurringinvoices', data);
    return response.data.recurring_invoice;
  }

  async getRecurringInvoice(recurringInvoiceId: string): Promise<any> {
    let http = this.getAxios();
    let response = await http.get(`/recurringinvoices/${safeSegment(recurringInvoiceId)}`);
    return response.data.recurring_invoice;
  }

  async updateRecurringInvoice(
    recurringInvoiceId: string,
    data: Record<string, any>
  ): Promise<any> {
    let http = this.getAxios();
    let response = await http.put(
      `/recurringinvoices/${safeSegment(recurringInvoiceId)}`,
      data
    );
    return response.data.recurring_invoice;
  }

  async deleteRecurringInvoice(recurringInvoiceId: string): Promise<void> {
    let http = this.getAxios();
    await http.delete(`/recurringinvoices/${safeSegment(recurringInvoiceId)}`);
  }

  async listRecurringInvoices(
    params?: Record<string, any>
  ): Promise<{ recurringInvoices: any[]; pageContext: any }> {
    let http = this.getAxios();
    let response = await http.get('/recurringinvoices', { params });
    return {
      recurringInvoices: response.data.recurring_invoices ?? [],
      pageContext: response.data.page_context
    };
  }

  async stopRecurringInvoice(recurringInvoiceId: string): Promise<void> {
    let http = this.getAxios();
    await http.post(`/recurringinvoices/${safeSegment(recurringInvoiceId)}/status/stop`);
  }

  async resumeRecurringInvoice(recurringInvoiceId: string): Promise<void> {
    let http = this.getAxios();
    await http.post(`/recurringinvoices/${safeSegment(recurringInvoiceId)}/status/resume`);
  }
}
