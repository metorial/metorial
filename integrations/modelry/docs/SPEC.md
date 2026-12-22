# Modelry integration

## Authentication

An API token is sent directly in the Authorization header. Obtain it from Modelry settings. The API base is https://api.modelry.ai/api/v1.

## Tools

- Products: create_product, get_product, update_product, delete_product, list_products.
- Workspaces: list_workspaces.
- Modeling requests: list_modeling_requests, get_modeling_request.

List tools expose optional pagination and filters. Modeling request lookup accepts an ID or SKU. Product updates require at least one field.

## Scope

Modeling request creation through tools, viewer operations, and file operations are not implemented.

## Events

Enable `modeling_request_created` or `modeling_request_status_changed` using the existing API token. The first completed scan records a baseline without sending historical events. Every 15 minutes the integration checks the [Modelry modeling request list](https://files.cgtarsenal.com/api/doc/index.html#api-ModelingRequests-GetModelingRequests). It watches the newest 5,000 requests and reads at most ten pages of 100 per poll. Larger scans resume on the next poll and do not replace the completed snapshot until the watched range has been read. If page membership or totals change during paging, the open scan restarts without replacing the snapshot. Sustained changes can delay a scan; intermediate statuses and requests deleted before a scan can be missed.

The event ID identifies the request and its creation time or status observation. An unchanged status does not produce duplicates. For example, a `modeling_request.status_changed` output includes `requestId: "27720"`, `status: "Finished"`, `previousStatus: "In Progress"`, the creation and observation timestamps, and the SKU and title when available.

`product_created` uses the timestamp and newest-first ordering documented by the [Modelry Products list](https://files.cgtarsenal.com/api/doc/index.html#api-Products-GetProducts). The first check starts watching without historical replay. Subsequent 15-minute checks resume after at most ten pages per poll and stop when they reach the previous timestamp. An open range supports at most 5,000 new products; it does not advance on an incomplete or invalid scan. The event ID combines the product ID and creation timestamp. For example, the output can include `productId: "27720"`, `createdAt: "2020-09-01T12:28:55.745Z"`, the SKU and title. Products deleted or not yet visible before a scan's timestamp advances can be missed.
