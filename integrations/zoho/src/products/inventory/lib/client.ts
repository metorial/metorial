import {
  buildApiServiceError,
  createApiServiceError,
  createAuthenticatedAxios,
  type createAxios
} from 'slates';
import { safeSegment } from '../../../lib/safe-segment';

export let ZOHO_INVENTORY_API_ORIGINS = {
  us: 'https://www.zohoapis.com',
  eu: 'https://www.zohoapis.eu',
  in: 'https://www.zohoapis.in',
  au: 'https://www.zohoapis.com.au',
  jp: 'https://www.zohoapis.jp',
  ca: 'https://www.zohoapis.ca',
  sa: 'https://www.zohoapis.sa'
} as const;

let zohoInventoryApiOriginSet = new Set<string>(Object.values(ZOHO_INVENTORY_API_ORIGINS));

type ZohoInventoryClientConfig = {
  token: string;
  organizationId?: string;
  apiDomain: string;
};

let requireZohoInventoryClientConfig = (config: ZohoInventoryClientConfig) => {
  if (typeof config?.token !== 'string' || !config.token) {
    throw createApiServiceError(
      'Zoho Inventory authentication state is missing an access token. Reconnect the account.'
    );
  }
  if (
    typeof config.apiDomain !== 'string' ||
    !zohoInventoryApiOriginSet.has(config.apiDomain)
  ) {
    throw createApiServiceError(
      'Zoho Inventory authentication state has an invalid API domain. Reconnect the account.'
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

export class ZohoInventoryClient {
  private http: ReturnType<typeof createAxios>;
  private organizationId?: string;

  constructor(config: ZohoInventoryClientConfig) {
    let auth = requireZohoInventoryClientConfig(config);
    this.organizationId = auth.organizationId;
    this.http = createAuthenticatedAxios({
      errorAdapter: error =>
        buildApiServiceError(error, {
          providerLabel: 'Zoho Inventory',
          reason: 'zoho_inventory_api_error'
        }),
      baseURL: `${auth.apiDomain}/inventory/v1`,
      allowAbsoluteUrls: false,
      headers: {
        Authorization: `Zoho-oauthtoken ${auth.token}`
      },
      params: {
        organization_id: auth.organizationId
      }
    });
    this.http.interceptors.response.use(verifyResponse);
  }

  // ─── Organizations ────────────────────────────────────────────

  async listOrganizations() {
    let response = await this.http.get('/organizations');
    return response.data;
  }

  async listLocations() {
    let response = await this.http.get('/locations');
    return response.data;
  }

  // ─── Items ────────────────────────────────────────────────────

  async listItems(
    params: {
      page?: number;
      per_page?: number;
      sort_column?: string;
      sort_order?: string;
      search_text?: string;
      filter_by?: string;
    } = {}
  ) {
    let response = await this.http.get('/items', { params });
    return response.data;
  }

  async getItem(itemId: string) {
    let response = await this.http.get(`/items/${safeSegment(itemId)}`);
    return response.data;
  }

  async createItem(data: Record<string, any>) {
    let response = await this.http.post('/items', data);
    return response.data;
  }

  async updateItem(itemId: string, data: Record<string, any>) {
    let response = await this.http.put(`/items/${safeSegment(itemId)}`, data);
    return response.data;
  }

  async deleteItem(itemId: string) {
    let response = await this.http.delete(`/items/${safeSegment(itemId)}`);
    return response.data;
  }

  async markItemActive(itemId: string) {
    let response = await this.http.post(`/items/${safeSegment(itemId)}/active`);
    return response.data;
  }

  async markItemInactive(itemId: string) {
    let response = await this.http.post(`/items/${safeSegment(itemId)}/inactive`);
    return response.data;
  }

  // ─── Item Groups ──────────────────────────────────────────────

  async listItemGroups(params: { page?: number; per_page?: number } = {}) {
    let response = await this.http.get('/itemgroups', { params });
    return response.data;
  }

  async getItemGroup(groupId: string) {
    let response = await this.http.get(`/itemgroups/${safeSegment(groupId)}`);
    return response.data;
  }

  async createItemGroup(data: Record<string, any>) {
    let response = await this.http.post('/itemgroups', data);
    return response.data;
  }

  async updateItemGroup(groupId: string, data: Record<string, any>) {
    let response = await this.http.put(`/itemgroups/${safeSegment(groupId)}`, data);
    return response.data;
  }

  async deleteItemGroup(groupId: string) {
    let response = await this.http.delete(`/itemgroups/${safeSegment(groupId)}`);
    return response.data;
  }

  // ─── Composite Items ──────────────────────────────────────────

  async listCompositeItems(params: { page?: number; per_page?: number } = {}) {
    let response = await this.http.get('/compositeitems', { params });
    return response.data;
  }

  async getCompositeItem(compositeItemId: string) {
    let response = await this.http.get(`/compositeitems/${safeSegment(compositeItemId)}`);
    return response.data;
  }

  async createCompositeItem(data: Record<string, any>) {
    let response = await this.http.post('/compositeitems', data);
    return response.data;
  }

  async updateCompositeItem(compositeItemId: string, data: Record<string, any>) {
    let response = await this.http.put(
      `/compositeitems/${safeSegment(compositeItemId)}`,
      data
    );
    return response.data;
  }

  async deleteCompositeItem(compositeItemId: string) {
    let response = await this.http.delete(`/compositeitems/${safeSegment(compositeItemId)}`);
    return response.data;
  }

  // ─── Inventory Adjustments ────────────────────────────────────

  async listInventoryAdjustments(
    params: {
      page?: number;
      per_page?: number;
      sort_column?: string;
      sort_order?: string;
    } = {}
  ) {
    let response = await this.http.get('/inventoryadjustments', { params });
    return response.data;
  }

  async getInventoryAdjustment(adjustmentId: string) {
    let response = await this.http.get(`/inventoryadjustments/${safeSegment(adjustmentId)}`);
    return response.data;
  }

  async createInventoryAdjustment(data: Record<string, any>) {
    let response = await this.http.post('/inventoryadjustments', data);
    return response.data;
  }

  async deleteInventoryAdjustment(adjustmentId: string) {
    let response = await this.http.delete(
      `/inventoryadjustments/${safeSegment(adjustmentId)}`
    );
    return response.data;
  }

  // ─── Transfer Orders ──────────────────────────────────────────

  async listTransferOrders(params: { page?: number; per_page?: number } = {}) {
    let response = await this.http.get('/transferorders', { params });
    return response.data;
  }

  async getTransferOrder(transferOrderId: string) {
    let response = await this.http.get(`/transferorders/${safeSegment(transferOrderId)}`);
    return response.data;
  }

  async createTransferOrder(data: Record<string, any>) {
    let response = await this.http.post('/transferorders', data);
    return response.data;
  }

  async updateTransferOrder(transferOrderId: string, data: Record<string, any>) {
    let response = await this.http.put(
      `/transferorders/${safeSegment(transferOrderId)}`,
      data
    );
    return response.data;
  }

  async deleteTransferOrder(transferOrderId: string) {
    let response = await this.http.delete(`/transferorders/${safeSegment(transferOrderId)}`);
    return response.data;
  }

  async markTransferOrderReceived(transferOrderId: string) {
    let response = await this.http.post(
      `/transferorders/${safeSegment(transferOrderId)}/markastransferred`
    );
    return response.data;
  }

  // ─── Contacts ─────────────────────────────────────────────────

  async listContacts(
    params: {
      page?: number;
      per_page?: number;
      sort_column?: string;
      sort_order?: string;
      search_text?: string;
      filter_by?: string;
      contact_type?: string;
    } = {}
  ) {
    let response = await this.http.get('/contacts', { params });
    return response.data;
  }

  async getContact(contactId: string) {
    let response = await this.http.get(`/contacts/${safeSegment(contactId)}`);
    return response.data;
  }

  async createContact(data: Record<string, any>) {
    let response = await this.http.post('/contacts', data);
    return response.data;
  }

  async updateContact(contactId: string, data: Record<string, any>) {
    let response = await this.http.put(`/contacts/${safeSegment(contactId)}`, data);
    return response.data;
  }

  async deleteContact(contactId: string) {
    let response = await this.http.delete(`/contacts/${safeSegment(contactId)}`);
    return response.data;
  }

  async markContactActive(contactId: string) {
    let response = await this.http.post(`/contacts/${safeSegment(contactId)}/active`);
    return response.data;
  }

  async markContactInactive(contactId: string) {
    let response = await this.http.post(`/contacts/${safeSegment(contactId)}/inactive`);
    return response.data;
  }

  // ─── Contact Persons ──────────────────────────────────────────

  async listContactPersons(contactId: string) {
    let response = await this.http.get(`/contacts/${safeSegment(contactId)}/contactpersons`);
    return response.data;
  }

  async createContactPerson(contactId: string, data: Record<string, any>) {
    let response = await this.http.post(
      `/contacts/${safeSegment(contactId)}/contactpersons`,
      data
    );
    return response.data;
  }

  async updateContactPerson(
    contactId: string,
    contactPersonId: string,
    data: Record<string, any>
  ) {
    let response = await this.http.put(
      `/contacts/${safeSegment(contactId)}/contactpersons/${safeSegment(contactPersonId)}`,
      data
    );
    return response.data;
  }

  async deleteContactPerson(contactId: string, contactPersonId: string) {
    let response = await this.http.delete(
      `/contacts/${safeSegment(contactId)}/contactpersons/${safeSegment(contactPersonId)}`
    );
    return response.data;
  }

  // ─── Sales Orders ─────────────────────────────────────────────

  async listSalesOrders(
    params: {
      page?: number;
      per_page?: number;
      sort_column?: string;
      sort_order?: string;
      search_text?: string;
      filter_by?: string;
      customer_id?: string;
    } = {}
  ) {
    let response = await this.http.get('/salesorders', { params });
    return response.data;
  }

  async getSalesOrder(salesOrderId: string) {
    let response = await this.http.get(`/salesorders/${safeSegment(salesOrderId)}`);
    return response.data;
  }

  async createSalesOrder(data: Record<string, any>) {
    let response = await this.http.post('/salesorders', data);
    return response.data;
  }

  async updateSalesOrder(salesOrderId: string, data: Record<string, any>) {
    let response = await this.http.put(`/salesorders/${safeSegment(salesOrderId)}`, data);
    return response.data;
  }

  async deleteSalesOrder(salesOrderId: string) {
    let response = await this.http.delete(`/salesorders/${safeSegment(salesOrderId)}`);
    return response.data;
  }

  async confirmSalesOrder(salesOrderId: string) {
    let response = await this.http.post(
      `/salesorders/${safeSegment(salesOrderId)}/status/confirmed`
    );
    return response.data;
  }

  async voidSalesOrder(salesOrderId: string) {
    let response = await this.http.post(
      `/salesorders/${safeSegment(salesOrderId)}/status/void`
    );
    return response.data;
  }

  // ─── Packages ─────────────────────────────────────────────────

  async listPackages(
    params: { page?: number; per_page?: number; salesorder_id?: string } = {}
  ) {
    let response = await this.http.get('/packages', { params });
    return response.data;
  }

  async getPackage(packageId: string) {
    let response = await this.http.get(`/packages/${safeSegment(packageId)}`);
    return response.data;
  }

  async createPackage(salesOrderId: string, data: Record<string, any>) {
    let response = await this.http.post('/packages', data, {
      params: { salesorder_id: salesOrderId }
    });
    return response.data;
  }

  async deletePackage(packageId: string) {
    let response = await this.http.delete(`/packages/${safeSegment(packageId)}`);
    return response.data;
  }

  // ─── Shipment Orders ──────────────────────────────────────────

  async listShipmentOrders(
    params: { page?: number; per_page?: number; salesorder_id?: string } = {}
  ) {
    let response = await this.http.get('/shipmentorders', { params });
    return response.data;
  }

  async getShipmentOrder(shipmentOrderId: string) {
    let response = await this.http.get(`/shipmentorders/${safeSegment(shipmentOrderId)}`);
    return response.data;
  }

  async createShipmentOrder(data: Record<string, any>) {
    let { salesorder_id, package_ids, ...body } = data;
    let response = await this.http.post('/shipmentorders', body, {
      params: {
        salesorder_id,
        package_ids: Array.isArray(package_ids) ? package_ids.join(',') : package_ids
      }
    });
    return response.data;
  }

  async deleteShipmentOrder(shipmentOrderId: string) {
    let response = await this.http.delete(`/shipmentorders/${safeSegment(shipmentOrderId)}`);
    return response.data;
  }

  async markShipmentDelivered(shipmentOrderId: string) {
    let response = await this.http.post(
      `/shipmentorders/${safeSegment(shipmentOrderId)}/status/delivered`
    );
    return response.data;
  }

  // ─── Invoices ─────────────────────────────────────────────────

  async listInvoices(
    params: {
      page?: number;
      per_page?: number;
      sort_column?: string;
      sort_order?: string;
      search_text?: string;
      filter_by?: string;
      customer_id?: string;
    } = {}
  ) {
    let response = await this.http.get('/invoices', { params });
    return response.data;
  }

  async getInvoice(invoiceId: string) {
    let response = await this.http.get(`/invoices/${safeSegment(invoiceId)}`);
    return response.data;
  }

  async createInvoice(data: Record<string, any>) {
    let response = await this.http.post('/invoices', data);
    return response.data;
  }

  async updateInvoice(invoiceId: string, data: Record<string, any>) {
    let response = await this.http.put(`/invoices/${safeSegment(invoiceId)}`, data);
    return response.data;
  }

  async deleteInvoice(invoiceId: string) {
    let response = await this.http.delete(`/invoices/${safeSegment(invoiceId)}`);
    return response.data;
  }

  async markInvoiceSent(invoiceId: string) {
    let response = await this.http.post(`/invoices/${safeSegment(invoiceId)}/status/sent`);
    return response.data;
  }

  async voidInvoice(invoiceId: string) {
    let response = await this.http.post(`/invoices/${safeSegment(invoiceId)}/status/void`);
    return response.data;
  }

  async emailInvoice(invoiceId: string, data: Record<string, any>) {
    let response = await this.http.post(`/invoices/${safeSegment(invoiceId)}/email`, data);
    return response.data;
  }

  // ─── Customer Payments ────────────────────────────────────────

  async listCustomerPayments(
    params: {
      page?: number;
      per_page?: number;
      customer_id?: string;
      filter_by?: string;
      sort_column?: string;
      sort_order?: string;
    } = {}
  ) {
    let response = await this.http.get('/customerpayments', { params });
    return response.data;
  }

  async getCustomerPayment(paymentId: string) {
    let response = await this.http.get(`/customerpayments/${safeSegment(paymentId)}`);
    return response.data;
  }

  async createCustomerPayment(data: Record<string, any>) {
    let response = await this.http.post('/customerpayments', data);
    return response.data;
  }

  async updateCustomerPayment(paymentId: string, data: Record<string, any>) {
    let response = await this.http.put(`/customerpayments/${safeSegment(paymentId)}`, data);
    return response.data;
  }

  async deleteCustomerPayment(paymentId: string) {
    let response = await this.http.delete(`/customerpayments/${safeSegment(paymentId)}`);
    return response.data;
  }

  // ─── Sales Returns ────────────────────────────────────────────

  async listSalesReturns(params: { page?: number; per_page?: number } = {}) {
    let response = await this.http.get('/salesreturns', { params });
    return response.data;
  }

  async getSalesReturn(salesReturnId: string) {
    let response = await this.http.get(`/salesreturns/${safeSegment(salesReturnId)}`);
    return response.data;
  }

  async createSalesReturn(data: Record<string, any>) {
    let response = await this.http.post('/salesreturns', data);
    return response.data;
  }

  async deleteSalesReturn(salesReturnId: string) {
    let response = await this.http.delete(`/salesreturns/${safeSegment(salesReturnId)}`);
    return response.data;
  }

  // ─── Credit Notes ─────────────────────────────────────────────

  async listCreditNotes(
    params: {
      page?: number;
      per_page?: number;
      customer_id?: string;
      filter_by?: string;
      sort_column?: string;
      sort_order?: string;
    } = {}
  ) {
    let response = await this.http.get('/creditnotes', { params });
    return response.data;
  }

  async getCreditNote(creditNoteId: string) {
    let response = await this.http.get(`/creditnotes/${safeSegment(creditNoteId)}`);
    return response.data;
  }

  async createCreditNote(data: Record<string, any>) {
    let response = await this.http.post('/creditnotes', data);
    return response.data;
  }

  async updateCreditNote(creditNoteId: string, data: Record<string, any>) {
    let response = await this.http.put(`/creditnotes/${safeSegment(creditNoteId)}`, data);
    return response.data;
  }

  async deleteCreditNote(creditNoteId: string) {
    let response = await this.http.delete(`/creditnotes/${safeSegment(creditNoteId)}`);
    return response.data;
  }

  async applyCreditToInvoice(
    creditNoteId: string,
    data: { invoices: Array<{ invoice_id: string; amount_applied: number }> }
  ) {
    let response = await this.http.post(
      `/creditnotes/${safeSegment(creditNoteId)}/invoices`,
      data
    );
    return response.data;
  }

  // ─── Purchase Orders ──────────────────────────────────────────

  async listPurchaseOrders(
    params: {
      page?: number;
      per_page?: number;
      sort_column?: string;
      sort_order?: string;
      search_text?: string;
      filter_by?: string;
      vendor_id?: string;
    } = {}
  ) {
    let response = await this.http.get('/purchaseorders', { params });
    return response.data;
  }

  async getPurchaseOrder(purchaseOrderId: string) {
    let response = await this.http.get(`/purchaseorders/${safeSegment(purchaseOrderId)}`);
    return response.data;
  }

  async createPurchaseOrder(data: Record<string, any>) {
    let response = await this.http.post('/purchaseorders', data);
    return response.data;
  }

  async updatePurchaseOrder(purchaseOrderId: string, data: Record<string, any>) {
    let response = await this.http.put(
      `/purchaseorders/${safeSegment(purchaseOrderId)}`,
      data
    );
    return response.data;
  }

  async deletePurchaseOrder(purchaseOrderId: string) {
    let response = await this.http.delete(`/purchaseorders/${safeSegment(purchaseOrderId)}`);
    return response.data;
  }

  async markPurchaseOrderIssued(purchaseOrderId: string) {
    let response = await this.http.post(
      `/purchaseorders/${safeSegment(purchaseOrderId)}/status/issued`
    );
    return response.data;
  }

  async cancelPurchaseOrder(purchaseOrderId: string) {
    let response = await this.http.post(
      `/purchaseorders/${safeSegment(purchaseOrderId)}/status/cancelled`
    );
    return response.data;
  }

  // ─── Purchase Receives ────────────────────────────────────────

  async listPurchaseReceives(
    params: { page?: number; per_page?: number; purchaseorder_id?: string } = {}
  ) {
    let response = await this.http.get('/purchasereceives', { params });
    return response.data;
  }

  async getPurchaseReceive(purchaseReceiveId: string) {
    let response = await this.http.get(`/purchasereceives/${safeSegment(purchaseReceiveId)}`);
    return response.data;
  }

  async createPurchaseReceive(data: Record<string, any>) {
    let response = await this.http.post('/purchasereceives', data);
    return response.data;
  }

  async deletePurchaseReceive(purchaseReceiveId: string) {
    let response = await this.http.delete(
      `/purchasereceives/${safeSegment(purchaseReceiveId)}`
    );
    return response.data;
  }

  // ─── Bills ────────────────────────────────────────────────────

  async listBills(
    params: {
      page?: number;
      per_page?: number;
      sort_column?: string;
      sort_order?: string;
      search_text?: string;
      filter_by?: string;
      vendor_id?: string;
    } = {}
  ) {
    let response = await this.http.get('/bills', { params });
    return response.data;
  }

  async getBill(billId: string) {
    let response = await this.http.get(`/bills/${safeSegment(billId)}`);
    return response.data;
  }

  async createBill(data: Record<string, any>) {
    let response = await this.http.post('/bills', data);
    return response.data;
  }

  async updateBill(billId: string, data: Record<string, any>) {
    let response = await this.http.put(`/bills/${safeSegment(billId)}`, data);
    return response.data;
  }

  async deleteBill(billId: string) {
    let response = await this.http.delete(`/bills/${safeSegment(billId)}`);
    return response.data;
  }

  async voidBill(billId: string) {
    let response = await this.http.post(`/bills/${safeSegment(billId)}/status/void`);
    return response.data;
  }

  async markBillOpen(billId: string) {
    let response = await this.http.post(`/bills/${safeSegment(billId)}/status/open`);
    return response.data;
  }

  // ─── Vendor Credits ───────────────────────────────────────────

  async listVendorCredits(
    params: { page?: number; per_page?: number; vendor_id?: string } = {}
  ) {
    let response = await this.http.get('/vendorcredits', { params });
    return response.data;
  }

  async getVendorCredit(vendorCreditId: string) {
    let response = await this.http.get(`/vendorcredits/${safeSegment(vendorCreditId)}`);
    return response.data;
  }

  async createVendorCredit(data: Record<string, any>) {
    let response = await this.http.post('/vendorcredits', data);
    return response.data;
  }

  async updateVendorCredit(vendorCreditId: string, data: Record<string, any>) {
    let response = await this.http.put(`/vendorcredits/${safeSegment(vendorCreditId)}`, data);
    return response.data;
  }

  async deleteVendorCredit(vendorCreditId: string) {
    let response = await this.http.delete(`/vendorcredits/${safeSegment(vendorCreditId)}`);
    return response.data;
  }

  // ─── Price Lists ──────────────────────────────────────────────

  async listPriceLists(params: { page?: number; per_page?: number } = {}) {
    let response = await this.http.get('/pricelists', { params });
    return response.data;
  }

  async getPriceList(priceListId: string) {
    let response = await this.http.get(`/pricelists/${safeSegment(priceListId)}`);
    return response.data;
  }

  async createPriceList(data: Record<string, any>) {
    let response = await this.http.post('/pricelists', data);
    return response.data;
  }

  async updatePriceList(priceListId: string, data: Record<string, any>) {
    let response = await this.http.put(`/pricelists/${safeSegment(priceListId)}`, data);
    return response.data;
  }

  async deletePriceList(priceListId: string) {
    let response = await this.http.delete(`/pricelists/${safeSegment(priceListId)}`);
    return response.data;
  }

  // ─── Taxes ────────────────────────────────────────────────────

  async listTaxes() {
    let response = await this.http.get('/settings/taxes');
    return response.data;
  }

  async getTax(taxId: string) {
    let response = await this.http.get(`/settings/taxes/${safeSegment(taxId)}`);
    return response.data;
  }

  async createTax(data: Record<string, any>) {
    let response = await this.http.post('/settings/taxes', data);
    return response.data;
  }

  async updateTax(taxId: string, data: Record<string, any>) {
    let response = await this.http.put(`/settings/taxes/${safeSegment(taxId)}`, data);
    return response.data;
  }

  async deleteTax(taxId: string) {
    let response = await this.http.delete(`/settings/taxes/${safeSegment(taxId)}`);
    return response.data;
  }

  // ─── Currencies ───────────────────────────────────────────────

  async listCurrencies() {
    let response = await this.http.get('/settings/currencies');
    return response.data;
  }

  async createCurrency(data: Record<string, any>) {
    let response = await this.http.post('/settings/currencies', data);
    return response.data;
  }

  // ─── Warehouses ───────────────────────────────────────────────

  async listWarehouses(params: { page?: number; per_page?: number } = {}) {
    let response = await this.http.get('/settings/warehouses', { params });
    return response.data;
  }

  async getWarehouse(warehouseId: string) {
    let response = await this.http.get(`/settings/warehouses/${safeSegment(warehouseId)}`);
    return response.data;
  }

  async createWarehouse(data: Record<string, any>) {
    let response = await this.http.post('/settings/warehouses', data);
    return response.data;
  }

  async updateWarehouse(warehouseId: string, data: Record<string, any>) {
    let response = await this.http.put(
      `/settings/warehouses/${safeSegment(warehouseId)}`,
      data
    );
    return response.data;
  }

  async deleteWarehouse(warehouseId: string) {
    let response = await this.http.delete(`/settings/warehouses/${safeSegment(warehouseId)}`);
    return response.data;
  }

  // ─── Users ────────────────────────────────────────────────────

  async listUsers() {
    let response = await this.http.get('/users');
    return response.data;
  }

  async getUser(userId: string) {
    let response = await this.http.get(`/users/${safeSegment(userId)}`);
    return response.data;
  }

  async getCurrentUser() {
    let response = await this.http.get('/users/me');
    return response.data;
  }
}
