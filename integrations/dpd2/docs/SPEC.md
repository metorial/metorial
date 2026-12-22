# Digital Product Delivery API v2

Fourteen public tools preserve thirteen existing keys and add an authenticated API-status check. See [README](../README.md) for credential, paging, exact-value, verification and retained-effect behavior.

## Purchase events

Enable `purchase_created` in `purchase_events` on a Basic Auth connection. The [purchase list](https://docs.getdpd.com/api/reference/operations/listpurchases/) reports newly created records at any status, not payment transitions. A record can yield `{ "purchaseId": 123, "storefrontId": 45, "createdAt": 1766386800, "status": "ACT", "currency": "USD", "total": "19.99" }`. Creation time is Unix seconds and the event ID is `storefrontId:purchaseId`.

The poller starts after activation's UTC second and runs every 15 minutes using durable checkpoints. It uses a two-minute visibility delay and scans up to ten pages per run, resuming incomplete windows until DPD reports `NOTFOUND`. Before any events are emitted, a page 101 probe splits dense creation windows as needed. Up to 100 data pages (10,000 rows) plus a `NOTFOUND` response on page 101 are supported per window. If a padded one-second window exceeds that bound, or an in-progress window grows past it, the checkpoint cannot safely advance. Late records inserted into closed windows or history no longer returned cannot be recovered. The separate [manual purchase notification verifier](https://docs.getdpd.com/api/notifications/) requires the Basic Auth credentials at delivery time and does not provide a webhook-specific verifier.

## Official references

- [API identity and hosted-site limitation](https://getdpd.com/docs/api/about.html)
- [Basic authentication](https://getdpd.com/docs/api/authentication.html)
- [Pagination and time zones](https://getdpd.com/docs/api/limits.html)
- [HTTP and JSON responses](https://getdpd.com/docs/api/response.html)
- [Ping and notification verification](https://getdpd.com/docs/api/general.html)
- [Storefronts](https://getdpd.com/docs/api/storefronts.html)
- [Products](https://getdpd.com/docs/api/products.html)
- [Purchases and reactivation](https://getdpd.com/docs/api/purchases.html)
- [Subscribers](https://getdpd.com/docs/api/subscribers.html)
- [Customers](https://getdpd.com/docs/api/customers.html)
- [Notification form fields](https://support.getdpd.com/hc/en-us/articles/201282853-IPN-Notification-URL)
- [Official PHP client](https://github.com/getdpd/getdpd-php)

The older PHP client confirms form-encoded POST transport, but its entitlement guidance differs from the API reference. Status is reported without an invented entitlement decision. The overview describes a read-only API while the detailed purchase reference explicitly documents reactivation; that narrow retained operation is supported with honest effects/readback limits.
