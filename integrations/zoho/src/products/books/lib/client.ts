import {
  buildApiServiceError,
  createApiServiceError,
  createAuthenticatedAxios,
  type createAxios
} from 'slates';
import { safeSegment } from '../../../lib/safe-segment';

export let ZOHO_BOOKS_API_ORIGINS = {
  us: 'https://www.zohoapis.com',
  eu: 'https://www.zohoapis.eu',
  in: 'https://www.zohoapis.in',
  au: 'https://www.zohoapis.com.au',
  jp: 'https://www.zohoapis.jp',
  ca: 'https://www.zohoapis.ca',
  sa: 'https://www.zohoapis.sa'
} as const;

let zohoBooksApiOriginSet = new Set<string>(Object.values(ZOHO_BOOKS_API_ORIGINS));

export interface ZohoClientConfig {
  token: string;
  organizationId?: string;
  apiDomain: string;
}

let requireZohoBooksClientConfig = (config: ZohoClientConfig) => {
  if (typeof config?.token !== 'string' || !config.token) {
    throw createApiServiceError(
      'Zoho Books authentication state is missing an access token. Reconnect the account.'
    );
  }
  if (typeof config.apiDomain !== 'string' || !zohoBooksApiOriginSet.has(config.apiDomain)) {
    throw createApiServiceError(
      'Zoho Books authentication state has an invalid API domain. Reconnect the account.'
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
  private http: ReturnType<typeof createAxios>;
  private organizationId?: string;

  constructor(config: ZohoClientConfig) {
    let auth = requireZohoBooksClientConfig(config);
    this.organizationId = auth.organizationId;
    this.http = createAuthenticatedAxios({
      errorAdapter: error =>
        buildApiServiceError(error, {
          providerLabel: 'Zoho Books',
          reason: 'zoho_books_api_error'
        }),
      baseURL: `${auth.apiDomain}/books/v3`,
      allowAbsoluteUrls: false,
      headers: { Authorization: `Zoho-oauthtoken ${auth.token}` }
    });
    this.http.interceptors.response.use(verifyResponse);
  }

  private params(extra?: Record<string, any>) {
    return { organization_id: this.organizationId, ...extra };
  }

  // ─── Contacts ──────────────────────────────────────────────

  async listContacts(query?: Record<string, any>) {
    let resp = await this.http.get('/contacts', { params: this.params(query) });
    return resp.data;
  }

  async getContact(contactId: string) {
    let resp = await this.http.get(`/contacts/${safeSegment(contactId)}`, {
      params: this.params()
    });
    return resp.data;
  }

  async createContact(data: Record<string, any>) {
    let resp = await this.http.post('/contacts', data, { params: this.params() });
    return resp.data;
  }

  async updateContact(contactId: string, data: Record<string, any>) {
    let resp = await this.http.put(`/contacts/${safeSegment(contactId)}`, data, {
      params: this.params()
    });
    return resp.data;
  }

  async deleteContact(contactId: string) {
    let resp = await this.http.delete(`/contacts/${safeSegment(contactId)}`, {
      params: this.params()
    });
    return resp.data;
  }

  async listContactPersons(contactId: string) {
    let resp = await this.http.get(`/contacts/${safeSegment(contactId)}/contactpersons`, {
      params: this.params()
    });
    return resp.data;
  }

  async markContactActive(contactId: string) {
    let resp = await this.http.post(`/contacts/${safeSegment(contactId)}/active`, null, {
      params: this.params()
    });
    return resp.data;
  }

  async markContactInactive(contactId: string) {
    let resp = await this.http.post(`/contacts/${safeSegment(contactId)}/inactive`, null, {
      params: this.params()
    });
    return resp.data;
  }

  // ─── Invoices ──────────────────────────────────────────────

  async listInvoices(query?: Record<string, any>) {
    let resp = await this.http.get('/invoices', { params: this.params(query) });
    return resp.data;
  }

  async getInvoice(invoiceId: string) {
    let resp = await this.http.get(`/invoices/${safeSegment(invoiceId)}`, {
      params: this.params()
    });
    return resp.data;
  }

  async createInvoice(data: Record<string, any>) {
    let resp = await this.http.post('/invoices', data, { params: this.params() });
    return resp.data;
  }

  async updateInvoice(invoiceId: string, data: Record<string, any>) {
    let resp = await this.http.put(`/invoices/${safeSegment(invoiceId)}`, data, {
      params: this.params()
    });
    return resp.data;
  }

  async deleteInvoice(invoiceId: string) {
    let resp = await this.http.delete(`/invoices/${safeSegment(invoiceId)}`, {
      params: this.params()
    });
    return resp.data;
  }

  async markInvoiceSent(invoiceId: string) {
    let resp = await this.http.post(`/invoices/${safeSegment(invoiceId)}/status/sent`, null, {
      params: this.params()
    });
    return resp.data;
  }

  async markInvoiceVoid(invoiceId: string) {
    let resp = await this.http.post(`/invoices/${safeSegment(invoiceId)}/status/void`, null, {
      params: this.params()
    });
    return resp.data;
  }

  async emailInvoice(invoiceId: string, emailData: Record<string, any>) {
    let resp = await this.http.post(`/invoices/${safeSegment(invoiceId)}/email`, emailData, {
      params: this.params()
    });
    return resp.data;
  }

  async applyCreditsToInvoice(invoiceId: string, creditsData: Record<string, any>) {
    let resp = await this.http.post(
      `/invoices/${safeSegment(invoiceId)}/credits`,
      creditsData,
      {
        params: this.params()
      }
    );
    return resp.data;
  }

  async writeOffInvoice(invoiceId: string) {
    let resp = await this.http.post(`/invoices/${safeSegment(invoiceId)}/writeoff`, null, {
      params: this.params()
    });
    return resp.data;
  }

  async cancelWriteOff(invoiceId: string) {
    let resp = await this.http.post(
      `/invoices/${safeSegment(invoiceId)}/writeoff/cancel`,
      null,
      {
        params: this.params()
      }
    );
    return resp.data;
  }

  // ─── Estimates ─────────────────────────────────────────────

  async listEstimates(query?: Record<string, any>) {
    let resp = await this.http.get('/estimates', { params: this.params(query) });
    return resp.data;
  }

  async getEstimate(estimateId: string) {
    let resp = await this.http.get(`/estimates/${safeSegment(estimateId)}`, {
      params: this.params()
    });
    return resp.data;
  }

  async createEstimate(data: Record<string, any>) {
    let resp = await this.http.post('/estimates', data, { params: this.params() });
    return resp.data;
  }

  async updateEstimate(estimateId: string, data: Record<string, any>) {
    let resp = await this.http.put(`/estimates/${safeSegment(estimateId)}`, data, {
      params: this.params()
    });
    return resp.data;
  }

  async deleteEstimate(estimateId: string) {
    let resp = await this.http.delete(`/estimates/${safeSegment(estimateId)}`, {
      params: this.params()
    });
    return resp.data;
  }

  async markEstimateSent(estimateId: string) {
    let resp = await this.http.post(
      `/estimates/${safeSegment(estimateId)}/status/sent`,
      null,
      {
        params: this.params()
      }
    );
    return resp.data;
  }

  async markEstimateAccepted(estimateId: string) {
    let resp = await this.http.post(
      `/estimates/${safeSegment(estimateId)}/status/accepted`,
      null,
      {
        params: this.params()
      }
    );
    return resp.data;
  }

  async markEstimateDeclined(estimateId: string) {
    let resp = await this.http.post(
      `/estimates/${safeSegment(estimateId)}/status/declined`,
      null,
      {
        params: this.params()
      }
    );
    return resp.data;
  }

  async convertEstimateToInvoice(estimateId: string) {
    let { estimate } = await this.getEstimate(estimateId);
    return this.createInvoice({
      customer_id: estimate.customer_id,
      estimate_id: estimateId,
      line_items: estimate.line_items.map((line: any) => ({
        item_id: line.item_id,
        name: line.name,
        description: line.description,
        rate: line.rate,
        quantity: line.quantity,
        tax_id: line.tax_id,
        discount: line.discount
      }))
    });
  }

  async emailEstimate(estimateId: string, emailData: Record<string, any>) {
    let resp = await this.http.post(`/estimates/${safeSegment(estimateId)}/email`, emailData, {
      params: this.params()
    });
    return resp.data;
  }

  // ─── Sales Orders ─────────────────────────────────────────

  async listSalesOrders(query?: Record<string, any>) {
    let resp = await this.http.get('/salesorders', { params: this.params(query) });
    return resp.data;
  }

  async getSalesOrder(salesOrderId: string) {
    let resp = await this.http.get(`/salesorders/${safeSegment(salesOrderId)}`, {
      params: this.params()
    });
    return resp.data;
  }

  async createSalesOrder(data: Record<string, any>) {
    let resp = await this.http.post('/salesorders', data, { params: this.params() });
    return resp.data;
  }

  async updateSalesOrder(salesOrderId: string, data: Record<string, any>) {
    let resp = await this.http.put(`/salesorders/${safeSegment(salesOrderId)}`, data, {
      params: this.params()
    });
    return resp.data;
  }

  async deleteSalesOrder(salesOrderId: string) {
    let resp = await this.http.delete(`/salesorders/${safeSegment(salesOrderId)}`, {
      params: this.params()
    });
    return resp.data;
  }

  async markSalesOrderOpen(salesOrderId: string) {
    let resp = await this.http.post(
      `/salesorders/${safeSegment(salesOrderId)}/status/open`,
      null,
      {
        params: this.params()
      }
    );
    return resp.data;
  }

  async markSalesOrderVoid(salesOrderId: string) {
    let resp = await this.http.post(
      `/salesorders/${safeSegment(salesOrderId)}/status/void`,
      null,
      {
        params: this.params()
      }
    );
    return resp.data;
  }

  async convertSalesOrderToInvoice(salesOrderId: string) {
    let resp = await this.http.post('/invoices/fromsalesorder', null, {
      params: this.params({ salesorder_id: salesOrderId })
    });
    return resp.data;
  }

  // ─── Purchase Orders ──────────────────────────────────────

  async listPurchaseOrders(query?: Record<string, any>) {
    let resp = await this.http.get('/purchaseorders', { params: this.params(query) });
    return resp.data;
  }

  async getPurchaseOrder(purchaseOrderId: string) {
    let resp = await this.http.get(`/purchaseorders/${safeSegment(purchaseOrderId)}`, {
      params: this.params()
    });
    return resp.data;
  }

  async createPurchaseOrder(data: Record<string, any>) {
    let resp = await this.http.post('/purchaseorders', data, { params: this.params() });
    return resp.data;
  }

  async updatePurchaseOrder(purchaseOrderId: string, data: Record<string, any>) {
    let resp = await this.http.put(`/purchaseorders/${safeSegment(purchaseOrderId)}`, data, {
      params: this.params()
    });
    return resp.data;
  }

  async deletePurchaseOrder(purchaseOrderId: string) {
    let resp = await this.http.delete(`/purchaseorders/${safeSegment(purchaseOrderId)}`, {
      params: this.params()
    });
    return resp.data;
  }

  async markPurchaseOrderOpen(purchaseOrderId: string) {
    let resp = await this.http.post(
      `/purchaseorders/${safeSegment(purchaseOrderId)}/status/open`,
      null,
      {
        params: this.params()
      }
    );
    return resp.data;
  }

  async convertPurchaseOrderToBill(purchaseOrderId: string) {
    let { purchaseorder } = await this.getPurchaseOrder(purchaseOrderId);
    return this.createBill({
      vendor_id: purchaseorder.vendor_id,
      purchaseorder_ids: [purchaseOrderId],
      bill_number: purchaseorder.purchaseorder_number,
      date: purchaseorder.date,
      line_items: purchaseorder.line_items.map((line: any) => ({
        purchaseorder_item_id: line.line_item_id,
        item_id: line.item_id,
        name: line.name,
        description: line.description,
        rate: line.rate,
        quantity: line.quantity,
        tax_id: line.tax_id
      }))
    });
  }

  // ─── Bills ─────────────────────────────────────────────────

  async listBills(query?: Record<string, any>) {
    let resp = await this.http.get('/bills', { params: this.params(query) });
    return resp.data;
  }

  async getBill(billId: string) {
    let resp = await this.http.get(`/bills/${safeSegment(billId)}`, { params: this.params() });
    return resp.data;
  }

  async createBill(data: Record<string, any>) {
    let resp = await this.http.post('/bills', data, { params: this.params() });
    return resp.data;
  }

  async updateBill(billId: string, data: Record<string, any>) {
    let resp = await this.http.put(`/bills/${safeSegment(billId)}`, data, {
      params: this.params()
    });
    return resp.data;
  }

  async deleteBill(billId: string) {
    let resp = await this.http.delete(`/bills/${safeSegment(billId)}`, {
      params: this.params()
    });
    return resp.data;
  }

  async markBillOpen(billId: string) {
    let resp = await this.http.post(`/bills/${safeSegment(billId)}/status/open`, null, {
      params: this.params()
    });
    return resp.data;
  }

  async markBillVoid(billId: string) {
    let resp = await this.http.post(`/bills/${safeSegment(billId)}/status/void`, null, {
      params: this.params()
    });
    return resp.data;
  }

  // ─── Expenses ──────────────────────────────────────────────

  async listExpenses(query?: Record<string, any>) {
    let resp = await this.http.get('/expenses', { params: this.params(query) });
    return resp.data;
  }

  async getExpense(expenseId: string) {
    let resp = await this.http.get(`/expenses/${safeSegment(expenseId)}`, {
      params: this.params()
    });
    return resp.data;
  }

  async createExpense(data: Record<string, any>) {
    let resp = await this.http.post('/expenses', data, { params: this.params() });
    return resp.data;
  }

  async updateExpense(expenseId: string, data: Record<string, any>) {
    let resp = await this.http.put(`/expenses/${safeSegment(expenseId)}`, data, {
      params: this.params()
    });
    return resp.data;
  }

  async deleteExpense(expenseId: string) {
    let resp = await this.http.delete(`/expenses/${safeSegment(expenseId)}`, {
      params: this.params()
    });
    return resp.data;
  }

  // ─── Customer Payments ─────────────────────────────────────

  async listCustomerPayments(query?: Record<string, any>) {
    let resp = await this.http.get('/customerpayments', { params: this.params(query) });
    return resp.data;
  }

  async getCustomerPayment(paymentId: string) {
    let resp = await this.http.get(`/customerpayments/${safeSegment(paymentId)}`, {
      params: this.params()
    });
    return resp.data;
  }

  async createCustomerPayment(data: Record<string, any>) {
    let resp = await this.http.post('/customerpayments', data, { params: this.params() });
    return resp.data;
  }

  async updateCustomerPayment(paymentId: string, data: Record<string, any>) {
    let resp = await this.http.put(`/customerpayments/${safeSegment(paymentId)}`, data, {
      params: this.params()
    });
    return resp.data;
  }

  async deleteCustomerPayment(paymentId: string) {
    let resp = await this.http.delete(`/customerpayments/${safeSegment(paymentId)}`, {
      params: this.params()
    });
    return resp.data;
  }

  // ─── Vendor Payments ───────────────────────────────────────

  async listVendorPayments(query?: Record<string, any>) {
    let resp = await this.http.get('/vendorpayments', { params: this.params(query) });
    return resp.data;
  }

  async getVendorPayment(paymentId: string) {
    let resp = await this.http.get(`/vendorpayments/${safeSegment(paymentId)}`, {
      params: this.params()
    });
    return resp.data;
  }

  async createVendorPayment(data: Record<string, any>) {
    let resp = await this.http.post('/vendorpayments', data, { params: this.params() });
    return resp.data;
  }

  async updateVendorPayment(paymentId: string, data: Record<string, any>) {
    let resp = await this.http.put(`/vendorpayments/${safeSegment(paymentId)}`, data, {
      params: this.params()
    });
    return resp.data;
  }

  async deleteVendorPayment(paymentId: string) {
    let resp = await this.http.delete(`/vendorpayments/${safeSegment(paymentId)}`, {
      params: this.params()
    });
    return resp.data;
  }

  // ─── Credit Notes ──────────────────────────────────────────

  async listCreditNotes(query?: Record<string, any>) {
    let resp = await this.http.get('/creditnotes', { params: this.params(query) });
    return resp.data;
  }

  async getCreditNote(creditNoteId: string) {
    let resp = await this.http.get(`/creditnotes/${safeSegment(creditNoteId)}`, {
      params: this.params()
    });
    return resp.data;
  }

  async createCreditNote(data: Record<string, any>) {
    let resp = await this.http.post('/creditnotes', data, { params: this.params() });
    return resp.data;
  }

  async updateCreditNote(creditNoteId: string, data: Record<string, any>) {
    let resp = await this.http.put(`/creditnotes/${safeSegment(creditNoteId)}`, data, {
      params: this.params()
    });
    return resp.data;
  }

  async deleteCreditNote(creditNoteId: string) {
    let resp = await this.http.delete(`/creditnotes/${safeSegment(creditNoteId)}`, {
      params: this.params()
    });
    return resp.data;
  }

  async applyCreditNoteToInvoices(
    creditNoteId: string,
    invoices: Array<{ invoice_id: string; amount_applied: number }>
  ) {
    let resp = await this.http.post(
      `/creditnotes/${safeSegment(creditNoteId)}/invoices`,
      { invoices },
      { params: this.params() }
    );
    return resp.data;
  }

  // ─── Vendor Credits (Debit Notes) ─────────────────────────

  async listVendorCredits(query?: Record<string, any>) {
    let resp = await this.http.get('/vendorcredits', { params: this.params(query) });
    return resp.data;
  }

  async getVendorCredit(vendorCreditId: string) {
    let resp = await this.http.get(`/vendorcredits/${safeSegment(vendorCreditId)}`, {
      params: this.params()
    });
    return resp.data;
  }

  async createVendorCredit(data: Record<string, any>) {
    let resp = await this.http.post('/vendorcredits', data, { params: this.params() });
    return resp.data;
  }

  async updateVendorCredit(vendorCreditId: string, data: Record<string, any>) {
    let resp = await this.http.put(`/vendorcredits/${safeSegment(vendorCreditId)}`, data, {
      params: this.params()
    });
    return resp.data;
  }

  async deleteVendorCredit(vendorCreditId: string) {
    let resp = await this.http.delete(`/vendorcredits/${safeSegment(vendorCreditId)}`, {
      params: this.params()
    });
    return resp.data;
  }

  // ─── Projects ──────────────────────────────────────────────

  async listProjects(query?: Record<string, any>) {
    let resp = await this.http.get('/projects', { params: this.params(query) });
    return resp.data;
  }

  async getProject(projectId: string) {
    let resp = await this.http.get(`/projects/${safeSegment(projectId)}`, {
      params: this.params()
    });
    return resp.data;
  }

  async createProject(data: Record<string, any>) {
    let resp = await this.http.post('/projects', data, { params: this.params() });
    return resp.data;
  }

  async updateProject(projectId: string, data: Record<string, any>) {
    let resp = await this.http.put(`/projects/${safeSegment(projectId)}`, data, {
      params: this.params()
    });
    return resp.data;
  }

  async deleteProject(projectId: string) {
    let resp = await this.http.delete(`/projects/${safeSegment(projectId)}`, {
      params: this.params()
    });
    return resp.data;
  }

  // ─── Time Entries ──────────────────────────────────────────

  async listTimeEntries(query?: Record<string, any>) {
    let resp = await this.http.get('/projects/timeentries', { params: this.params(query) });
    return resp.data;
  }

  async getTimeEntry(timeEntryId: string) {
    let resp = await this.http.get(`/projects/timeentries/${safeSegment(timeEntryId)}`, {
      params: this.params()
    });
    return resp.data;
  }

  async logTimeEntry(data: Record<string, any>) {
    let resp = await this.http.post('/projects/timeentries', data, { params: this.params() });
    return resp.data;
  }

  async updateTimeEntry(timeEntryId: string, data: Record<string, any>) {
    let resp = await this.http.put(`/projects/timeentries/${safeSegment(timeEntryId)}`, data, {
      params: this.params()
    });
    return resp.data;
  }

  async deleteTimeEntry(timeEntryId: string) {
    let resp = await this.http.delete(`/projects/timeentries/${safeSegment(timeEntryId)}`, {
      params: this.params()
    });
    return resp.data;
  }

  async startTimer(timeEntryId: string) {
    let resp = await this.http.post(
      `/projects/timeentries/${safeSegment(timeEntryId)}/timer/start`,
      null,
      {
        params: this.params()
      }
    );
    return resp.data;
  }

  async stopTimer(_timeEntryId: string) {
    let resp = await this.http.post('/projects/timeentries/timer/stop', null, {
      params: this.params()
    });
    return resp.data;
  }

  // ─── Items ─────────────────────────────────────────────────

  async listItems(query?: Record<string, any>) {
    let resp = await this.http.get('/items', { params: this.params(query) });
    return resp.data;
  }

  async getItem(itemId: string) {
    let resp = await this.http.get(`/items/${safeSegment(itemId)}`, { params: this.params() });
    return resp.data;
  }

  async createItem(data: Record<string, any>) {
    let resp = await this.http.post('/items', data, { params: this.params() });
    return resp.data;
  }

  async updateItem(itemId: string, data: Record<string, any>) {
    let resp = await this.http.put(`/items/${safeSegment(itemId)}`, data, {
      params: this.params()
    });
    return resp.data;
  }

  async deleteItem(itemId: string) {
    let resp = await this.http.delete(`/items/${safeSegment(itemId)}`, {
      params: this.params()
    });
    return resp.data;
  }

  async markItemActive(itemId: string) {
    let resp = await this.http.post(`/items/${safeSegment(itemId)}/active`, null, {
      params: this.params()
    });
    return resp.data;
  }

  async markItemInactive(itemId: string) {
    let resp = await this.http.post(`/items/${safeSegment(itemId)}/inactive`, null, {
      params: this.params()
    });
    return resp.data;
  }

  // ─── Banking ───────────────────────────────────────────────

  async listBankAccounts(query?: Record<string, any>) {
    let resp = await this.http.get('/bankaccounts', { params: this.params(query) });
    return resp.data;
  }

  async getBankAccount(accountId: string) {
    let resp = await this.http.get(`/bankaccounts/${safeSegment(accountId)}`, {
      params: this.params()
    });
    return resp.data;
  }

  async listBankTransactions(query?: Record<string, any>) {
    let resp = await this.http.get('/banktransactions', { params: this.params(query) });
    return resp.data;
  }

  async getBankTransaction(transactionId: string) {
    let resp = await this.http.get(`/banktransactions/${safeSegment(transactionId)}`, {
      params: this.params()
    });
    return resp.data;
  }

  async createBankTransaction(data: Record<string, any>) {
    let resp = await this.http.post('/banktransactions', data, { params: this.params() });
    return resp.data;
  }

  async matchBankTransaction(transactionId: string, data: Record<string, any>) {
    let resp = await this.http.post(
      `/banktransactions/${safeSegment(transactionId)}/match`,
      data,
      {
        params: this.params()
      }
    );
    return resp.data;
  }

  async unmatchBankTransaction(transactionId: string) {
    let resp = await this.http.post(
      `/banktransactions/${safeSegment(transactionId)}/unmatch`,
      null,
      {
        params: this.params()
      }
    );
    return resp.data;
  }

  // ─── Chart of Accounts ────────────────────────────────────

  async listChartOfAccounts(query?: Record<string, any>) {
    let resp = await this.http.get('/chartofaccounts', { params: this.params(query) });
    return resp.data;
  }

  async getChartOfAccount(accountId: string) {
    let resp = await this.http.get(`/chartofaccounts/${safeSegment(accountId)}`, {
      params: this.params()
    });
    return resp.data;
  }

  async createChartOfAccount(data: Record<string, any>) {
    let resp = await this.http.post('/chartofaccounts', data, { params: this.params() });
    return resp.data;
  }

  async updateChartOfAccount(accountId: string, data: Record<string, any>) {
    let resp = await this.http.put(`/chartofaccounts/${safeSegment(accountId)}`, data, {
      params: this.params()
    });
    return resp.data;
  }

  async deleteChartOfAccount(accountId: string) {
    let resp = await this.http.delete(`/chartofaccounts/${safeSegment(accountId)}`, {
      params: this.params()
    });
    return resp.data;
  }

  // ─── Journals ──────────────────────────────────────────────

  async listJournals(query?: Record<string, any>) {
    let resp = await this.http.get('/journals', { params: this.params(query) });
    return resp.data;
  }

  async getJournal(journalId: string) {
    let resp = await this.http.get(`/journals/${safeSegment(journalId)}`, {
      params: this.params()
    });
    return resp.data;
  }

  async createJournal(data: Record<string, any>) {
    let resp = await this.http.post('/journals', data, { params: this.params() });
    return resp.data;
  }

  async updateJournal(journalId: string, data: Record<string, any>) {
    let resp = await this.http.put(`/journals/${safeSegment(journalId)}`, data, {
      params: this.params()
    });
    return resp.data;
  }

  async deleteJournal(journalId: string) {
    let resp = await this.http.delete(`/journals/${safeSegment(journalId)}`, {
      params: this.params()
    });
    return resp.data;
  }

  // ─── Taxes ─────────────────────────────────────────────────

  async listTaxes(query?: Record<string, any>) {
    let resp = await this.http.get('/settings/taxes', { params: this.params(query) });
    return resp.data;
  }

  async getTax(taxId: string) {
    let resp = await this.http.get(`/settings/taxes/${safeSegment(taxId)}`, {
      params: this.params()
    });
    return resp.data;
  }

  async createTax(data: Record<string, any>) {
    let resp = await this.http.post('/settings/taxes', data, { params: this.params() });
    return resp.data;
  }

  async updateTax(taxId: string, data: Record<string, any>) {
    let resp = await this.http.put(`/settings/taxes/${safeSegment(taxId)}`, data, {
      params: this.params()
    });
    return resp.data;
  }

  async deleteTax(taxId: string) {
    let resp = await this.http.delete(`/settings/taxes/${safeSegment(taxId)}`, {
      params: this.params()
    });
    return resp.data;
  }

  // ─── Currencies ────────────────────────────────────────────

  async listCurrencies(query?: Record<string, any>) {
    let resp = await this.http.get('/settings/currencies', { params: this.params(query) });
    return resp.data;
  }

  async createCurrency(data: Record<string, any>) {
    let resp = await this.http.post('/settings/currencies', data, { params: this.params() });
    return resp.data;
  }

  // ─── Organizations ────────────────────────────────────────

  async listOrganizations() {
    let resp = await this.http.get('/organizations', { params: this.params() });
    return resp.data;
  }

  async getOrganization(organizationId: string) {
    let resp = await this.http.get(`/organizations/${safeSegment(organizationId)}`, {
      params: this.params()
    });
    return resp.data;
  }

  // ─── Recurring Invoices ───────────────────────────────────

  async listRecurringInvoices(query?: Record<string, any>) {
    let resp = await this.http.get('/recurringinvoices', { params: this.params(query) });
    return resp.data;
  }

  async getRecurringInvoice(recurringInvoiceId: string) {
    let resp = await this.http.get(`/recurringinvoices/${safeSegment(recurringInvoiceId)}`, {
      params: this.params()
    });
    return resp.data;
  }

  async createRecurringInvoice(data: Record<string, any>) {
    let resp = await this.http.post('/recurringinvoices', data, { params: this.params() });
    return resp.data;
  }

  async updateRecurringInvoice(recurringInvoiceId: string, data: Record<string, any>) {
    let resp = await this.http.put(
      `/recurringinvoices/${safeSegment(recurringInvoiceId)}`,
      data,
      {
        params: this.params()
      }
    );
    return resp.data;
  }

  async deleteRecurringInvoice(recurringInvoiceId: string) {
    let resp = await this.http.delete(
      `/recurringinvoices/${safeSegment(recurringInvoiceId)}`,
      {
        params: this.params()
      }
    );
    return resp.data;
  }
}
