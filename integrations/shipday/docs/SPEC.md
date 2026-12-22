# Shipday integration

See the current [tool specification](../SPEC.md).

## Delivery outcomes

Enable `order_delivered` or `order_delivery_failed` in `delivery_events` using the existing dispatcher API key. The [Orders Query API](https://docs.shipday.com/reference/delivery-orders-query) observes `ALREADY_DELIVERED` and `FAILED_DELIVERY` using `deliveryTime` and `failedDeliveryTime` respectively. A result can be `{ "orderId": 123456, "orderNumber": "808713698", "companyId": 14849, "status": "ALREADY_DELIVERED", "occurredAt": "2026-12-21T15:00:00.000Z" }`. The event ID combines company, order, status and the normalized UTC outcome time.

Polling runs every 15 minutes with a two-minute visibility delay and needs durable checkpoints. It starts at activation and reads orders placed at most seven days before the last checkpoint. It can miss older orders, intermediate outcomes replaced before a poll, and late data published after a window closes.

Each scan keeps its outcome cutoff fixed. Dense placement ranges split into smaller time slices, with at most two slice attempts per poll; completed slices are checkpointed with their events. A one-row probe after ten 100-row pages detects overflow. If even one millisecond of placement time (including a one-millisecond query pad on either side) returns more than 1,000 orders for one outcome, that slice cannot advance. The outcome checkpoint advances only after both statuses are fully scanned.

[Order webhooks](https://docs.shipday.com/reference/order-status-update-2) are configured separately and identify the company in the payload. Shipday documents company discovery on its [partner-only endpoint](https://docs.shipday.com/reference/retrieve-members), not for the dispatcher credential. No partner permission is requested.
