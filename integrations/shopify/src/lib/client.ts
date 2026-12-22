import { createAxios } from '@slates/provider';
import { shopifyApiError, shopifyServiceError } from './errors';

let dnsLabel = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;

let safeSegment = (value: string | number) => {
  let segment = String(value);
  if (
    !segment ||
    segment === '.' ||
    segment === '..' ||
    /[/\\]/.test(segment) ||
    /\p{Cc}/u.test(segment)
  ) {
    throw shopifyServiceError(`Invalid path segment: ${JSON.stringify(segment)}`);
  }
  return encodeURIComponent(segment);
};

export class ShopifyClient {
  private http: ReturnType<typeof createAxios>;
  private shopDomain: string;
  private apiVersion: string;

  constructor(config: { token: string; shopDomain: string; apiVersion: string }) {
    this.shopDomain =
      typeof config.shopDomain === 'string'
        ? config.shopDomain
            .trim()
            .replace(/^https?:\/\//i, '')
            .replace(/\/+$/, '')
            .replace(/\.myshopify\.com$/i, '')
        : '';
    if (!this.shopDomain) {
      throw shopifyServiceError('shopDomain is required.');
    }
    if (!dnsLabel.test(this.shopDomain)) {
      throw shopifyServiceError('shopDomain must be a valid myshopify.com store subdomain.');
    }

    this.apiVersion = config.apiVersion;
    this.http = createAxios({
      baseURL: `https://${this.shopDomain}.myshopify.com/admin/api/${safeSegment(this.apiVersion)}`,
      headers: {
        'X-Shopify-Access-Token': config.token,
        'Content-Type': 'application/json'
      }
    });

    this.http.interceptors.response.use(
      response => response,
      error => Promise.reject(shopifyApiError(error))
    );
  }

  private metafieldsPath(resource: string, resourceId?: string, metafieldId?: string) {
    if (resource === 'shop') {
      return metafieldId ? `/metafields/${safeSegment(metafieldId)}.json` : '/metafields.json';
    }

    if (!resourceId) {
      throw shopifyServiceError('resourceId is required for resource metafields.');
    }

    let basePath = `/${safeSegment(resource)}/${safeSegment(resourceId)}/metafields`;
    return metafieldId ? `${basePath}/${safeSegment(metafieldId)}.json` : `${basePath}.json`;
  }

  // ---- Products ----

  async listProductsCreatedInWindow(filter: string) {
    let response = await this.http.post('/graphql.json', {
      query: `query CreatedProducts($filter: String!) {
        shop { id myshopifyDomain }
        products(first: 100, sortKey: ID, query: $filter) {
          nodes { id title handle status createdAt }
          pageInfo { hasNextPage }
        }
      }`,
      variables: { filter }
    });
    return response.data as unknown;
  }

  async listOrdersCreatedInWindow(filter: string) {
    let response = await this.http.post('/graphql.json', {
      query: `query CreatedOrders($filter: String!) {
        shop { id myshopifyDomain }
        orders(first: 100, sortKey: ID, query: $filter) {
          nodes {
            id name createdAt test displayFinancialStatus displayFulfillmentStatus
            currentTotalPriceSet { shopMoney { amount currencyCode } }
          }
          pageInfo { hasNextPage }
        }
      }`,
      variables: { filter }
    });
    return response.data as unknown;
  }

  async listProducts(params?: {
    limit?: number;
    sinceId?: string;
    title?: string;
    vendor?: string;
    handle?: string;
    productType?: string;
    collectionId?: string;
    status?: string;
    createdAtMin?: string;
    createdAtMax?: string;
    updatedAtMin?: string;
    updatedAtMax?: string;
    pageInfo?: string;
    fields?: string;
  }) {
    let queryParams: Record<string, any> = {};
    if (params?.limit) queryParams.limit = params.limit;
    if (params?.sinceId) queryParams.since_id = params.sinceId;
    if (params?.title) queryParams.title = params.title;
    if (params?.vendor) queryParams.vendor = params.vendor;
    if (params?.handle) queryParams.handle = params.handle;
    if (params?.productType) queryParams.product_type = params.productType;
    if (params?.collectionId) queryParams.collection_id = params.collectionId;
    if (params?.status) queryParams.status = params.status;
    if (params?.createdAtMin) queryParams.created_at_min = params.createdAtMin;
    if (params?.createdAtMax) queryParams.created_at_max = params.createdAtMax;
    if (params?.updatedAtMin) queryParams.updated_at_min = params.updatedAtMin;
    if (params?.updatedAtMax) queryParams.updated_at_max = params.updatedAtMax;
    if (params?.pageInfo) queryParams.page_info = params.pageInfo;
    if (params?.fields) queryParams.fields = params.fields;

    let response = await this.http.get('/products.json', { params: queryParams });
    return response.data.products;
  }

  async getProduct(productId: string) {
    let response = await this.http.get(`/products/${safeSegment(productId)}.json`);
    return response.data.product;
  }

  async createProduct(product: Record<string, any>) {
    let response = await this.http.post('/products.json', { product });
    return response.data.product;
  }

  async updateProduct(productId: string, product: Record<string, any>) {
    let response = await this.http.put(`/products/${safeSegment(productId)}.json`, {
      product
    });
    return response.data.product;
  }

  async deleteProduct(productId: string) {
    await this.http.delete(`/products/${safeSegment(productId)}.json`);
  }

  async getProductCount(params?: {
    vendor?: string;
    productType?: string;
    collectionId?: string;
    status?: string;
  }) {
    let queryParams: Record<string, any> = {};
    if (params?.vendor) queryParams.vendor = params.vendor;
    if (params?.productType) queryParams.product_type = params.productType;
    if (params?.collectionId) queryParams.collection_id = params.collectionId;
    if (params?.status) queryParams.status = params.status;
    let response = await this.http.get('/products/count.json', { params: queryParams });
    return response.data.count;
  }

  // ---- Product Variants ----

  async listVariants(productId: string, params?: { limit?: number; sinceId?: string }) {
    let queryParams: Record<string, any> = {};
    if (params?.limit) queryParams.limit = params.limit;
    if (params?.sinceId) queryParams.since_id = params.sinceId;
    let response = await this.http.get(`/products/${safeSegment(productId)}/variants.json`, {
      params: queryParams
    });
    return response.data.variants;
  }

  async createVariant(productId: string, variant: Record<string, any>) {
    let response = await this.http.post(`/products/${safeSegment(productId)}/variants.json`, {
      variant
    });
    return response.data.variant;
  }

  async updateVariant(variantId: string, variant: Record<string, any>) {
    let response = await this.http.put(`/variants/${safeSegment(variantId)}.json`, {
      variant
    });
    return response.data.variant;
  }

  async deleteVariant(productId: string, variantId: string) {
    await this.http.delete(
      `/products/${safeSegment(productId)}/variants/${safeSegment(variantId)}.json`
    );
  }

  // ---- Orders ----

  async listOrders(params?: {
    limit?: number;
    sinceId?: string;
    status?: string;
    financialStatus?: string;
    fulfillmentStatus?: string;
    createdAtMin?: string;
    createdAtMax?: string;
    updatedAtMin?: string;
    updatedAtMax?: string;
    fields?: string;
    pageInfo?: string;
    ids?: string;
  }) {
    let queryParams: Record<string, any> = {};
    if (params?.limit) queryParams.limit = params.limit;
    if (params?.sinceId) queryParams.since_id = params.sinceId;
    if (params?.status) queryParams.status = params.status;
    if (params?.financialStatus) queryParams.financial_status = params.financialStatus;
    if (params?.fulfillmentStatus) queryParams.fulfillment_status = params.fulfillmentStatus;
    if (params?.createdAtMin) queryParams.created_at_min = params.createdAtMin;
    if (params?.createdAtMax) queryParams.created_at_max = params.createdAtMax;
    if (params?.updatedAtMin) queryParams.updated_at_min = params.updatedAtMin;
    if (params?.updatedAtMax) queryParams.updated_at_max = params.updatedAtMax;
    if (params?.fields) queryParams.fields = params.fields;
    if (params?.pageInfo) queryParams.page_info = params.pageInfo;
    if (params?.ids) queryParams.ids = params.ids;

    let response = await this.http.get('/orders.json', { params: queryParams });
    return response.data.orders;
  }

  async getOrder(orderId: string) {
    let response = await this.http.get(`/orders/${safeSegment(orderId)}.json`);
    return response.data.order;
  }

  async getOrderCount(params?: {
    status?: string;
    financialStatus?: string;
    fulfillmentStatus?: string;
  }) {
    let queryParams: Record<string, any> = {};
    if (params?.status) queryParams.status = params.status;
    if (params?.financialStatus) queryParams.financial_status = params.financialStatus;
    if (params?.fulfillmentStatus) queryParams.fulfillment_status = params.fulfillmentStatus;
    let response = await this.http.get('/orders/count.json', { params: queryParams });
    return response.data.count;
  }

  async closeOrder(orderId: string) {
    let response = await this.http.post(`/orders/${safeSegment(orderId)}/close.json`);
    return response.data.order;
  }

  async openOrder(orderId: string) {
    let response = await this.http.post(`/orders/${safeSegment(orderId)}/open.json`);
    return response.data.order;
  }

  async cancelOrder(
    orderId: string,
    params?: { reason?: string; email?: boolean; restock?: boolean }
  ) {
    let response = await this.http.post(
      `/orders/${safeSegment(orderId)}/cancel.json`,
      params || {}
    );
    return response.data.order;
  }

  async createOrder(order: Record<string, any>) {
    let response = await this.http.post('/orders.json', { order });
    return response.data.order;
  }

  async updateOrder(orderId: string, order: Record<string, any>) {
    let response = await this.http.put(`/orders/${safeSegment(orderId)}.json`, { order });
    return response.data.order;
  }

  // ---- Customers ----

  async listCustomers(params?: {
    limit?: number;
    sinceId?: string;
    createdAtMin?: string;
    createdAtMax?: string;
    updatedAtMin?: string;
    updatedAtMax?: string;
    fields?: string;
    pageInfo?: string;
    ids?: string;
  }) {
    let queryParams: Record<string, any> = {};
    if (params?.limit) queryParams.limit = params.limit;
    if (params?.sinceId) queryParams.since_id = params.sinceId;
    if (params?.createdAtMin) queryParams.created_at_min = params.createdAtMin;
    if (params?.createdAtMax) queryParams.created_at_max = params.createdAtMax;
    if (params?.updatedAtMin) queryParams.updated_at_min = params.updatedAtMin;
    if (params?.updatedAtMax) queryParams.updated_at_max = params.updatedAtMax;
    if (params?.fields) queryParams.fields = params.fields;
    if (params?.pageInfo) queryParams.page_info = params.pageInfo;
    if (params?.ids) queryParams.ids = params.ids;

    let response = await this.http.get('/customers.json', { params: queryParams });
    return response.data.customers;
  }

  async getCustomer(customerId: string) {
    let customers = await this.listCustomers({ ids: customerId, limit: 1 });
    let customer = customers[0];
    if (!customer) {
      throw shopifyServiceError(`Customer ${customerId} was not found.`);
    }
    return customer;
  }

  async createCustomer(customer: Record<string, any>) {
    let response = await this.http.post('/customers.json', { customer });
    return response.data.customer;
  }

  async updateCustomer(customerId: string, customer: Record<string, any>) {
    let response = await this.http.put(`/customers/${safeSegment(customerId)}.json`, {
      customer
    });
    return response.data.customer;
  }

  async deleteCustomer(customerId: string) {
    await this.http.delete(`/customers/${safeSegment(customerId)}.json`);
  }

  async searchCustomers(query: string, params?: { limit?: number; fields?: string }) {
    let queryParams: Record<string, any> = { query };
    if (params?.limit) queryParams.limit = params.limit;
    if (params?.fields) queryParams.fields = params.fields;
    let response = await this.http.get('/customers/search.json', { params: queryParams });
    return response.data.customers;
  }

  async getCustomerCount() {
    let response = await this.http.get('/customers/count.json');
    return response.data.count;
  }

  async getCustomerOrders(customerId: string, params?: { status?: string; limit?: number }) {
    let queryParams: Record<string, any> = {};
    if (params?.status) queryParams.status = params.status;
    if (params?.limit) queryParams.limit = params.limit;
    let response = await this.http.get(`/customers/${safeSegment(customerId)}/orders.json`, {
      params: queryParams
    });
    return response.data.orders;
  }

  // ---- Inventory ----

  async listInventoryLevels(params: {
    inventoryItemIds?: string;
    locationIds?: string;
    limit?: number;
    pageInfo?: string;
  }) {
    let queryParams: Record<string, any> = {};
    if (params.inventoryItemIds) queryParams.inventory_item_ids = params.inventoryItemIds;
    if (params.locationIds) queryParams.location_ids = params.locationIds;
    if (params.limit) queryParams.limit = params.limit;
    if (params.pageInfo) queryParams.page_info = params.pageInfo;
    let response = await this.http.get('/inventory_levels.json', { params: queryParams });
    return response.data.inventory_levels;
  }

  async setInventoryLevel(params: {
    inventoryItemId: string;
    locationId: string;
    available: number;
  }) {
    let response = await this.http.post('/inventory_levels/set.json', {
      inventory_item_id: params.inventoryItemId,
      location_id: params.locationId,
      available: params.available
    });
    return response.data.inventory_level;
  }

  async adjustInventoryLevel(params: {
    inventoryItemId: string;
    locationId: string;
    availableAdjustment: number;
  }) {
    let response = await this.http.post('/inventory_levels/adjust.json', {
      inventory_item_id: params.inventoryItemId,
      location_id: params.locationId,
      available_adjustment: params.availableAdjustment
    });
    return response.data.inventory_level;
  }

  async getInventoryItem(inventoryItemId: string) {
    let response = await this.http.get(
      `/inventory_items/${safeSegment(inventoryItemId)}.json`
    );
    return response.data.inventory_item;
  }

  async updateInventoryItem(inventoryItemId: string, inventoryItem: Record<string, any>) {
    let response = await this.http.put(
      `/inventory_items/${safeSegment(inventoryItemId)}.json`,
      {
        inventory_item: inventoryItem
      }
    );
    return response.data.inventory_item;
  }

  // ---- Locations ----

  async listLocations() {
    let response = await this.http.get('/locations.json');
    return response.data.locations;
  }

  async getLocation(locationId: string) {
    let response = await this.http.get(`/locations/${safeSegment(locationId)}.json`);
    return response.data.location;
  }

  async getLocationInventoryLevels(
    locationId: string,
    params?: { limit?: number; pageInfo?: string }
  ) {
    let queryParams: Record<string, any> = {};
    if (params?.limit) queryParams.limit = params.limit;
    if (params?.pageInfo) queryParams.page_info = params.pageInfo;
    let response = await this.http.get(
      `/locations/${safeSegment(locationId)}/inventory_levels.json`,
      {
        params: queryParams
      }
    );
    return response.data.inventory_levels;
  }

  // ---- Fulfillments ----

  async listFulfillments(
    orderId: string,
    params?: { limit?: number; sinceId?: string; pageInfo?: string }
  ) {
    let queryParams: Record<string, any> = {};
    if (params?.limit) queryParams.limit = params.limit;
    if (params?.sinceId) queryParams.since_id = params.sinceId;
    if (params?.pageInfo) queryParams.page_info = params.pageInfo;
    let response = await this.http.get(`/orders/${safeSegment(orderId)}/fulfillments.json`, {
      params: queryParams
    });
    return response.data.fulfillments;
  }

  async createFulfillment(fulfillment: Record<string, any>) {
    let response = await this.http.post('/fulfillments.json', { fulfillment });
    return response.data.fulfillment;
  }

  async updateFulfillmentTracking(fulfillmentId: string, tracking: Record<string, any>) {
    let response = await this.http.post(
      `/fulfillments/${safeSegment(fulfillmentId)}/update_tracking.json`,
      {
        fulfillment: tracking
      }
    );
    return response.data.fulfillment;
  }

  async cancelFulfillment(fulfillmentId: string) {
    let response = await this.http.post(
      `/fulfillments/${safeSegment(fulfillmentId)}/cancel.json`
    );
    return response.data.fulfillment;
  }

  // ---- Fulfillment Orders ----

  async listFulfillmentOrders(orderId: string) {
    let response = await this.http.get(
      `/orders/${safeSegment(orderId)}/fulfillment_orders.json`
    );
    return response.data.fulfillment_orders;
  }

  // ---- Collections ----

  async listCustomCollections(params?: {
    limit?: number;
    sinceId?: string;
    title?: string;
    productId?: string;
    handle?: string;
    updatedAtMin?: string;
    pageInfo?: string;
  }) {
    let queryParams: Record<string, any> = {};
    if (params?.limit) queryParams.limit = params.limit;
    if (params?.sinceId) queryParams.since_id = params.sinceId;
    if (params?.title) queryParams.title = params.title;
    if (params?.productId) queryParams.product_id = params.productId;
    if (params?.handle) queryParams.handle = params.handle;
    if (params?.updatedAtMin) queryParams.updated_at_min = params.updatedAtMin;
    if (params?.pageInfo) queryParams.page_info = params.pageInfo;
    let response = await this.http.get('/custom_collections.json', { params: queryParams });
    return response.data.custom_collections;
  }

  async getCustomCollection(collectionId: string) {
    let response = await this.http.get(
      `/custom_collections/${safeSegment(collectionId)}.json`
    );
    return response.data.custom_collection;
  }

  async createCustomCollection(collection: Record<string, any>) {
    let response = await this.http.post('/custom_collections.json', {
      custom_collection: collection
    });
    return response.data.custom_collection;
  }

  async updateCustomCollection(collectionId: string, collection: Record<string, any>) {
    let response = await this.http.put(
      `/custom_collections/${safeSegment(collectionId)}.json`,
      {
        custom_collection: collection
      }
    );
    return response.data.custom_collection;
  }

  async deleteCustomCollection(collectionId: string) {
    await this.http.delete(`/custom_collections/${safeSegment(collectionId)}.json`);
  }

  async listSmartCollections(params?: {
    limit?: number;
    sinceId?: string;
    title?: string;
    productId?: string;
    handle?: string;
    updatedAtMin?: string;
    pageInfo?: string;
  }) {
    let queryParams: Record<string, any> = {};
    if (params?.limit) queryParams.limit = params.limit;
    if (params?.sinceId) queryParams.since_id = params.sinceId;
    if (params?.title) queryParams.title = params.title;
    if (params?.productId) queryParams.product_id = params.productId;
    if (params?.handle) queryParams.handle = params.handle;
    if (params?.updatedAtMin) queryParams.updated_at_min = params.updatedAtMin;
    if (params?.pageInfo) queryParams.page_info = params.pageInfo;
    let response = await this.http.get('/smart_collections.json', { params: queryParams });
    return response.data.smart_collections;
  }

  async getSmartCollection(collectionId: string) {
    let response = await this.http.get(`/smart_collections/${safeSegment(collectionId)}.json`);
    return response.data.smart_collection;
  }

  async createSmartCollection(collection: Record<string, any>) {
    let response = await this.http.post('/smart_collections.json', {
      smart_collection: collection
    });
    return response.data.smart_collection;
  }

  async updateSmartCollection(collectionId: string, collection: Record<string, any>) {
    let response = await this.http.put(
      `/smart_collections/${safeSegment(collectionId)}.json`,
      {
        smart_collection: collection
      }
    );
    return response.data.smart_collection;
  }

  async deleteSmartCollection(collectionId: string) {
    await this.http.delete(`/smart_collections/${safeSegment(collectionId)}.json`);
  }

  async listCollects(params?: {
    productId?: string;
    collectionId?: string;
    limit?: number;
    pageInfo?: string;
  }) {
    let queryParams: Record<string, any> = {};
    if (params?.productId) queryParams.product_id = params.productId;
    if (params?.collectionId) queryParams.collection_id = params.collectionId;
    if (params?.limit) queryParams.limit = params.limit;
    if (params?.pageInfo) queryParams.page_info = params.pageInfo;
    let response = await this.http.get('/collects.json', { params: queryParams });
    return response.data.collects;
  }

  async addProductToCollection(productId: string, collectionId: string) {
    let response = await this.http.post('/collects.json', {
      collect: { product_id: productId, collection_id: collectionId }
    });
    return response.data.collect;
  }

  async removeProductFromCollection(collectId: string) {
    await this.http.delete(`/collects/${safeSegment(collectId)}.json`);
  }

  // ---- Draft Orders ----

  async listDraftOrders(params?: {
    limit?: number;
    sinceId?: string;
    status?: string;
    updatedAtMin?: string;
    pageInfo?: string;
    fields?: string;
  }) {
    let queryParams: Record<string, any> = {};
    if (params?.limit) queryParams.limit = params.limit;
    if (params?.sinceId) queryParams.since_id = params.sinceId;
    if (params?.status) queryParams.status = params.status;
    if (params?.updatedAtMin) queryParams.updated_at_min = params.updatedAtMin;
    if (params?.pageInfo) queryParams.page_info = params.pageInfo;
    if (params?.fields) queryParams.fields = params.fields;
    let response = await this.http.get('/draft_orders.json', { params: queryParams });
    return response.data.draft_orders;
  }

  async getDraftOrder(draftOrderId: string) {
    let response = await this.http.get(`/draft_orders/${safeSegment(draftOrderId)}.json`);
    return response.data.draft_order;
  }

  async createDraftOrder(draftOrder: Record<string, any>) {
    let response = await this.http.post('/draft_orders.json', { draft_order: draftOrder });
    return response.data.draft_order;
  }

  async updateDraftOrder(draftOrderId: string, draftOrder: Record<string, any>) {
    let response = await this.http.put(`/draft_orders/${safeSegment(draftOrderId)}.json`, {
      draft_order: draftOrder
    });
    return response.data.draft_order;
  }

  async deleteDraftOrder(draftOrderId: string) {
    await this.http.delete(`/draft_orders/${safeSegment(draftOrderId)}.json`);
  }

  async completeDraftOrder(draftOrderId: string, paymentPending?: boolean) {
    let params: Record<string, any> = {};
    if (paymentPending !== undefined) params.payment_pending = paymentPending;
    let response = await this.http.put(
      `/draft_orders/${safeSegment(draftOrderId)}/complete.json`,
      params
    );
    return response.data.draft_order;
  }

  async sendDraftOrderInvoice(draftOrderId: string, invoice?: Record<string, any>) {
    let response = await this.http.post(
      `/draft_orders/${safeSegment(draftOrderId)}/send_invoice.json`,
      {
        draft_order_invoice: invoice || {}
      }
    );
    return response.data.draft_order_invoice;
  }

  // ---- Discounts (Price Rules & Discount Codes) ----

  async listPriceRules(params?: { limit?: number; sinceId?: string; pageInfo?: string }) {
    let queryParams: Record<string, any> = {};
    if (params?.limit) queryParams.limit = params.limit;
    if (params?.sinceId) queryParams.since_id = params.sinceId;
    if (params?.pageInfo) queryParams.page_info = params.pageInfo;
    let response = await this.http.get('/price_rules.json', { params: queryParams });
    return response.data.price_rules;
  }

  async getPriceRule(priceRuleId: string) {
    let response = await this.http.get(`/price_rules/${safeSegment(priceRuleId)}.json`);
    return response.data.price_rule;
  }

  async createPriceRule(priceRule: Record<string, any>) {
    let response = await this.http.post('/price_rules.json', { price_rule: priceRule });
    return response.data.price_rule;
  }

  async updatePriceRule(priceRuleId: string, priceRule: Record<string, any>) {
    let response = await this.http.put(`/price_rules/${safeSegment(priceRuleId)}.json`, {
      price_rule: priceRule
    });
    return response.data.price_rule;
  }

  async deletePriceRule(priceRuleId: string) {
    await this.http.delete(`/price_rules/${safeSegment(priceRuleId)}.json`);
  }

  async listDiscountCodes(
    priceRuleId: string,
    params?: { limit?: number; pageInfo?: string }
  ) {
    let queryParams: Record<string, any> = {};
    if (params?.limit) queryParams.limit = params.limit;
    if (params?.pageInfo) queryParams.page_info = params.pageInfo;
    let response = await this.http.get(
      `/price_rules/${safeSegment(priceRuleId)}/discount_codes.json`,
      {
        params: queryParams
      }
    );
    return response.data.discount_codes;
  }

  async createDiscountCode(priceRuleId: string, discountCode: Record<string, any>) {
    let response = await this.http.post(
      `/price_rules/${safeSegment(priceRuleId)}/discount_codes.json`,
      {
        discount_code: discountCode
      }
    );
    return response.data.discount_code;
  }

  async updateDiscountCode(
    priceRuleId: string,
    discountCodeId: string,
    discountCode: Record<string, any>
  ) {
    let response = await this.http.put(
      `/price_rules/${safeSegment(priceRuleId)}/discount_codes/${safeSegment(discountCodeId)}.json`,
      { discount_code: discountCode }
    );
    return response.data.discount_code;
  }

  async deleteDiscountCode(priceRuleId: string, discountCodeId: string) {
    await this.http.delete(
      `/price_rules/${safeSegment(priceRuleId)}/discount_codes/${safeSegment(discountCodeId)}.json`
    );
  }

  async lookupDiscountCode(code: string) {
    let response = await this.http.get('/discount_codes/lookup.json', { params: { code } });
    return response.data.discount_code;
  }

  // ---- Webhooks ----

  async listWebhooks(params?: { topic?: string; limit?: number; pageInfo?: string }) {
    let queryParams: Record<string, any> = {};
    if (params?.topic) queryParams.topic = params.topic;
    if (params?.limit) queryParams.limit = params.limit;
    if (params?.pageInfo) queryParams.page_info = params.pageInfo;
    let response = await this.http.get('/webhooks.json', { params: queryParams });
    return response.data.webhooks;
  }

  async createWebhook(webhook: { topic: string; address: string; format?: string }) {
    let response = await this.http.post('/webhooks.json', {
      webhook: {
        topic: webhook.topic,
        address: webhook.address,
        format: webhook.format || 'json'
      }
    });
    return response.data.webhook;
  }

  async deleteWebhook(webhookId: string) {
    await this.http.delete(`/webhooks/${safeSegment(webhookId)}.json`);
  }

  async getWebhook(webhookId: string) {
    let response = await this.http.get(`/webhooks/${safeSegment(webhookId)}.json`);
    return response.data.webhook;
  }

  // ---- Shop ----

  async getShop() {
    let response = await this.http.get('/shop.json');
    return response.data.shop;
  }

  // ---- Transactions ----

  async listTransactions(orderId: string) {
    let response = await this.http.get(`/orders/${safeSegment(orderId)}/transactions.json`);
    return response.data.transactions;
  }

  // ---- Refunds ----

  async listRefunds(orderId: string) {
    let response = await this.http.get(`/orders/${safeSegment(orderId)}/refunds.json`);
    return response.data.refunds;
  }

  async createRefund(orderId: string, refund: Record<string, any>) {
    let response = await this.http.post(`/orders/${safeSegment(orderId)}/refunds.json`, {
      refund
    });
    return response.data.refund;
  }

  async calculateRefund(orderId: string, refund: Record<string, any>) {
    let response = await this.http.post(
      `/orders/${safeSegment(orderId)}/refunds/calculate.json`,
      {
        refund
      }
    );
    return response.data.refund;
  }

  // ---- Product Images ----

  async listProductImages(productId: string) {
    let response = await this.http.get(`/products/${safeSegment(productId)}/images.json`);
    return response.data.images;
  }

  async createProductImage(productId: string, image: Record<string, any>) {
    let response = await this.http.post(`/products/${safeSegment(productId)}/images.json`, {
      image
    });
    return response.data.image;
  }

  async deleteProductImage(productId: string, imageId: string) {
    await this.http.delete(
      `/products/${safeSegment(productId)}/images/${safeSegment(imageId)}.json`
    );
  }

  // ---- Metafields ----

  async listMetafields(
    resource: string,
    resourceId?: string,
    params?: { limit?: number; namespace?: string }
  ) {
    let queryParams: Record<string, any> = {};
    if (params?.limit) queryParams.limit = params.limit;
    if (params?.namespace) queryParams.namespace = params.namespace;
    let response = await this.http.get(this.metafieldsPath(resource, resourceId), {
      params: queryParams
    });
    return response.data.metafields;
  }

  async getMetafield(resource: string, resourceId: string | undefined, metafieldId: string) {
    let response = await this.http.get(this.metafieldsPath(resource, resourceId, metafieldId));
    return response.data.metafield;
  }

  async createMetafield(
    resource: string,
    resourceId: string | undefined,
    metafield: Record<string, any>
  ) {
    let response = await this.http.post(this.metafieldsPath(resource, resourceId), {
      metafield
    });
    return response.data.metafield;
  }

  async updateMetafield(
    resource: string,
    resourceId: string | undefined,
    metafieldId: string,
    metafield: Record<string, any>
  ) {
    let response = await this.http.put(
      this.metafieldsPath(resource, resourceId, metafieldId),
      {
        metafield: { id: metafieldId, ...metafield }
      }
    );
    return response.data.metafield;
  }

  async deleteMetafield(
    resource: string,
    resourceId: string | undefined,
    metafieldId: string
  ) {
    await this.http.delete(this.metafieldsPath(resource, resourceId, metafieldId));
  }

  // ---- Pages ----

  async listPages(params?: {
    limit?: number;
    sinceId?: string;
    title?: string;
    pageInfo?: string;
  }) {
    let queryParams: Record<string, any> = {};
    if (params?.limit) queryParams.limit = params.limit;
    if (params?.sinceId) queryParams.since_id = params.sinceId;
    if (params?.title) queryParams.title = params.title;
    if (params?.pageInfo) queryParams.page_info = params.pageInfo;
    let response = await this.http.get('/pages.json', { params: queryParams });
    return response.data.pages;
  }

  async getPage(pageId: string) {
    let response = await this.http.get(`/pages/${safeSegment(pageId)}.json`);
    return response.data.page;
  }

  async createPage(page: Record<string, any>) {
    let response = await this.http.post('/pages.json', { page });
    return response.data.page;
  }

  async updatePage(pageId: string, page: Record<string, any>) {
    let response = await this.http.put(`/pages/${safeSegment(pageId)}.json`, { page });
    return response.data.page;
  }

  async deletePage(pageId: string) {
    await this.http.delete(`/pages/${safeSegment(pageId)}.json`);
  }
}
