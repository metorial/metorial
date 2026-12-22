# <img src="https://provider-logos.metorial-cdn.com/magento.png" height="20"> Magento

Manage online stores on the Magento/Adobe Commerce eCommerce platform. Create, update, and delete products across multiple types (simple, configurable, bundle, grouped, virtual). Manage product catalogs, categories, attributes, images, and pricing. Process the full order lifecycle: create carts, add items, set shipping and billing addresses, estimate shipping costs, place orders, create invoices, generate shipments, and issue credit memo refunds. Manage customer accounts, profiles, addresses, and customer groups. Handle multi-source inventory across warehouses, check stock salability, and assign products to sources. Support the complete shopping cart and checkout flow for both logged-in customers and guests, including coupon codes, shipping estimation, and payment method selection. Manage CMS pages and content blocks. Configure store settings, tax rules, tax rates, and tier pricing. Search and filter across collections using complex criteria with pagination and sorting. B2B features include company accounts, shared catalogs, negotiable quotes, and purchase orders.

## Events

Enable **Order Created** on an HTTPS Magento Open Source or Adobe Commerce
connection with permission to list sales orders. It checks every 15 minutes
from activation. Example:
`{"storeUrl":"https://shop.example.com","storeCode":"default","orderId":3003,"storeId":1,"orderNumber":"WA0003003","createdAt":"2026-12-21T18:00:00.000Z","status":"pending"}`.
The store URL and order ID identify the event on retries. Status is current at
observation; removed orders cannot be recovered. See
[Search using REST endpoints](https://developer.adobe.com/commerce/webapi/rest/use-rest/performing-searches/).

## Tools

### Fulfill Order

Process order fulfillment by creating invoices, shipments, or credit memos (refunds). Handles the complete post-order workflow for an order.

### Get Store Info

Retrieve store configuration, websites, store groups, currencies, and available countries. Useful for understanding the store setup and retrieving reference data needed for other operations.

### Manage Cart

Create and manage shopping carts. Create carts for customers or guests, add/update/remove items, estimate shipping methods, apply or remove coupon codes, and view cart contents. Supports the full pre-checkout shopping experience.

### Manage Category

Create, update, retrieve, or delete product categories. View the full category tree or manage individual categories. Assign and remove products from categories.

### Manage CMS Content

Create, update, retrieve, list, or delete CMS pages and blocks. Manage static content pages with SEO metadata and reusable content blocks used throughout the storefront.

### Manage Customer

Create, update, retrieve, or delete customer accounts in Magento. Manage customer profiles including names, email, group, and addresses.

### Manage Inventory

View and update product inventory levels. Check stock status, get source item quantities across multiple warehouses, update stock quantities, and verify product salability for a given stock.

### Manage Order

Retrieve order details or perform order actions including adding comments, cancelling, holding, and unholding orders. Use the order entity ID (not the increment ID) for all operations.

### Manage Product

Create, update, retrieve, or delete products in the Magento catalog. Supports all product types including simple, configurable, bundle, grouped, and virtual. Set pricing, status, visibility, weight, custom attributes, and more.

### Manage Product Media

List, add, update, or delete product media gallery entries. Use this for product images and storefront image roles such as image, small_image, and thumbnail.

### Search Customers

Search and filter customer accounts using flexible criteria. Find customers by email, name, group, registration date, or any customer field. Supports pagination and sorting.

### Search Orders

Search and filter orders using flexible criteria. Find orders by status, customer email, date range, total amount, or any order field. Supports sorting and pagination for large result sets.

### Search Products

Search and filter products in the Magento catalog using flexible criteria. Supports filtering by any product attribute, sorting, and pagination. Use this to find products by name, SKU, price range, status, type, or custom attributes.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
