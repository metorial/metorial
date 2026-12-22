# Lemon Squeezy Integration Specification

## Overview

Lemon Squeezy is a merchant-of-record platform for selling digital products, software, and subscriptions. It handles payments, tax compliance, subscription billing, license key management, and digital product delivery. The integration exposes high-value API operations for stores, products, variants, prices, files, checkouts, webhooks, orders, order items, customers, subscriptions, subscription invoices, subscription items, discounts, discount redemptions, and license keys.

## Authentication

The Lemon Squeezy API uses API keys to authenticate requests. You can view and manage your API keys in your Lemon Squeezy account settings.

To access API endpoints, you'll need to create an API key by navigating to **Settings » API** in your Lemon Squeezy dashboard.

The API uses Bearer authentication for all requests. Include the API key in the `Authorization` header:

```
Authorization: Bearer {api_key}
```

The Lemon Squeezy API can be accessed from `https://api.lemonsqueezy.com/v1/`. All requests should be made over HTTPS and every request requires authentication.

You can build and test a full API integration with Lemon Squeezy using Test Mode. Any API keys created in test mode will interact with your test mode store data. When you are ready to go live with your integration, make sure to create an API key in live mode and use that in your production application.

## Features

### Store Management

Retrieve information about your Lemon Squeezy stores, including store details and settings. A store is the top-level entity that contains all products, orders, and other resources.

### Product, Variant, Price & File Management

The API covers all data types used in your store such as Products, Customers, Discounts and Files. You can use the API to manage your store as well as set up payments for customers, access prior orders and manage ongoing subscriptions and software license keys. Products can have multiple variants representing different pricing tiers or configurations.

- List products and variants, with product filtering for variants.
- List prices for variants, including package, renewal, setup fee, trial, and tier metadata.
- List files attached to variants, including file names, identifiers, version, size, status, and download URL metadata.

### Checkout Creation

A checkout represents a custom checkout page. Checkouts can be used to customize the checkout experience for a specific variant/product without having to create a new product in the dashboard.

- Supports custom pricing, pre-filled customer data, discount codes, and custom metadata.
- Checkout options allow controlling UI elements like button color, logo visibility, trial skipping, and locale.
- Generates a unique checkout URL that can be shared with customers.
- Checkouts can have expiration dates.

### Order Management

Access and manage orders placed in your store. Orders contain details about the customer, pricing (including tax and discounts), currency, and status. You can also list order items and issue refunds for orders via the API.

### Subscription Management

The API covers essential subscription management tasks. You'll learn how to programmatically change subscription plans, handle cancellations, implement pausing and resuming functionality, and manage other key aspects of your subscription-based service.

- Change subscription plans (upgrade/downgrade) by updating the variant.
- Cancel and resume subscriptions during the grace period.
- Pausing a subscription is a great option if you want to keep a subscription active but pause regular payment collection.
- Access subscription invoices for billing history, including status and refund state filters.
- Track usage-based billing through subscription items.

### Customer Management

Retrieve and manage customer records associated with your store. Customers are linked to orders, subscriptions, and license keys.

### Discount Management

Create and manage discount codes for your store.

- Supports percentage-based and fixed-amount discounts.
- Discounts can be limited to specific products/variants. They can also be limited to a maximum number of redemptions.
- Discounts support start dates and expiration dates, or can be perpetual.
- Track discount usage through discount redemptions.

### License Key Management

License keys are a feature in Lemon Squeezy, which lets you control access to your external application via orders and subscriptions. You can turn on license keys at a product and variant level. You have options for length of license and how many activations are allowed for each license.

- Retrieve and list license keys and their activation instances.
- Update administrative license key settings such as activation limits, disabled state, and expiration.
- If your product is a subscription, the license length is tied to the subscription's lifecycle. When a subscription becomes expired, the related license key's status will automatically become expired.

### File Management

Access digital files associated with your products for download delivery.

### Webhook Management

Webhooks are used to send event data to an external system (i.e. your application). Using the API, you can set up webhooks and subscribe to events programmatically. Create, update, delete, and list webhooks via the API. Each webhook requires a signing secret for request verification and is associated with a specific store.

## Events

Enable `order_events` or `subscription_events` in **Store Events**. Choose live or test mode to match the supplied API key. The key must list stores and create, retrieve and delete webhooks for them. The integration discovers stores automatically and subscribes to `order_created`, `order_refunded`, `subscription_created`, and `subscription_updated` via the [webhook API](https://docs.lemonsqueezy.com/api/webhooks/create-webhook). See [available event types](https://docs.lemonsqueezy.com/help/webhooks/event-types).

Example: `{"resourceId":"1","storeId":"1","customerId":"1","status":"paid","testMode":false,"createdAt":"2021-08-17T09:45:53Z","updatedAt":"2021-08-17T09:45:53Z"}`. This is the resource snapshot at delivery time. The event ID combines store, mode and a digest of the signed body. Byte-identical deliveries are indistinguishable and deduplicate within the delivery window. The provider does not include a signed delivery timestamp, so an older valid request can be indistinguishable from a genuine retry. These triggers do not backfill missed webhooks. If a webhook was deleted externally, keep the creating key available to confirm cleanup.

### Provider event reference

For [order webhook payloads](https://docs.lemonsqueezy.com/help/webhooks/webhook-requests), the signed first order item can supply the mode when the order-level flag is absent. Its order ID must match and conflicting mode flags are rejected.

Webhooks enable Lemon Squeezy to automatically send data to your application in response to specific store events, ensuring your users remain informed and maintain access to their products.

Webhooks can be configured via the dashboard or the API. Each webhook requires a callback URL, a signing secret (HMAC-SHA256 via the `X-Signature` header), and a selection of event types. Webhooks can optionally be created in test mode.

### Order Events

Events related to order lifecycle:

- `order_created` — This event lets you know when new orders are placed.
- `order_refunded` — Fired when an order is refunded.

### Subscription Events

Events covering the full subscription lifecycle:

- `subscription_created` — This event lets you know when new subscriptions are created.
- `subscription_updated` — This event keeps your application up-to-date with all changes to a subscription. Fired alongside most other subscription events.
- `subscription_cancelled` — Fired when a subscription is cancelled (enters grace period).
- `subscription_resumed` — Fired when a cancelled or paused subscription is resumed.
- `subscription_expired` — Fired when a subscription fully expires.
- `subscription_paused` — Occurs when a subscription's payment collection is paused.
- `subscription_unpaused` — Occurs when a subscription's payment collection is resumed after being previously paused.

### Subscription Payment Events

Events related to subscription billing:

- `subscription_payment_success` — This event lets you save billing histories for your subscribing customers. Fired for both initial payments and renewals.
- `subscription_payment_failed` — Occurs when a subscription renewal payment fails.
- `subscription_payment_recovered` — Occurs when a subscription has a successful payment after a failed payment.
- `subscription_payment_refunded` — Occurs when a subscription payment is refunded.

### License Key Events

Events related to software license keys:

- `license_key_created` — Fired when a new license key is generated after a purchase.
- `license_key_updated` — Fired so you can watch for license key updates and update your application accordingly.

### Affiliate Events

- `affiliate_activated` — Fired so you can watch for affiliate activations and update your application accordingly.
