# imgix API coverage

The integration uses the current Bearer JSON:API Management API at `https://api.imgix.com/api/v1`. Fourteen public tools retain all twelve original keys. It does not upload origin objects or expose administrative user/key operations.

| Tools | API behavior |
| --- | --- |
| list_sources / get_source | Native zero-based source pages and exact source reads; safe configuration and actual account relationship when provided. |
| create_source / update_source | POST 201 and PATCH 200 with JSON:API type/id. Deployment, cache and security belong inside the deployment object. Full replacement requires explicit complete credentials/settings. Azure create/replacement is refused before sending its SAS credential; use the dashboard. Azure reads and direct name/enabled changes remain supported. No source deletion endpoint is claimed. |
| list_assets / get_asset / update_asset | Source-scoped paths; native opaque cursor and 10000-or-more count cap; exact asset identity; metadata list/object replacement. |
| add_asset | POST empty object, HTTP 202: origin indexing is queued. A later GET establishes availability. |
| refresh_asset | POST empty object, HTTP 200 asset receipt: origin re-fetch, reprocess on ETag change, cache purge; no erase guarantee. |
| purge_cache | POST JSON:API purge, HTTP 200 exact purge ID. Duplicate requests can return 409; no automatic retries. |
| get_reports | Native pages or exact report, including credit reports; optional completed report parts. Reports retained 90 days; no invented renewal contract. |
| build_render_url / generate_signed_url | Local HTTPS URL construction, UTF-8 path/query encoding, base64url parameters ending in 64, MD5 lowercase hexadecimal signatures with s last. Source-based signing uses the current internal token. |
| download_asset | Read an existing asset and active deployed source, validate assigned domain, and provide a downloadable rendering URL. Web Proxy arbitrary-origin delivery is excluded. Explicit signed expiry supports current-source renewal. |

Rendering URLs can cause billed rendering/delivery when used. Sources, metadata history, origin data and cached files can remain after disabling, refresh or purge. Provider permissions, plans, deployment time and metadata availability remain provider-dependent.

## Asset Manager events

Select one Asset Manager `sourceId`; the key needs **Asset Manager Browse** and the source needs Enterprise asset timestamps. `list_sources` can discover IDs with the separate **Sources** permission. Disable the watch to stop polling; no webhook is installed.

The `asset_events` group polls every 15 minutes. `asset_added` uses `date_created`, the first time Asset Manager indexed the asset; `asset_updated` uses `date_modified` when it differs from creation. For example, an event can return `sourceId: "source123"`, `assetId: "source123/marketing/logo.png"`, `originPath: "/marketing/logo.png"`, `mediaKind: "image"` and `occurredAt: "2026-12-21T09:30:00Z"`. IDs are stable for the source, asset, event type and timestamp.

The first successful poll does not emit historical assets. Subsequent reads use a durable checkpoint and a 15-minute overlap. Each sort scans at most ten pages of up to 1,000 assets, the documented page maximum. If either sort cannot finish, the poll reports an error without emitting events or advancing the checkpoint. To recover if retries keep hitting the limit, disable the watch and create a new watch for the same source after activity slows. The new watch starts at its first successful poll and does not replay missed changes. These are snapshots of latest timestamps: multiple edits between polls or within one second, changes not visible by the end of the overlap, deletes, and origin changes not indexed by imgix may not be reported.

Official references: [overview](https://docs.imgix.com/en-US/apis/management/overview), [general usage](https://docs.imgix.com/en-US/apis/management/general-usage), [sources](https://docs.imgix.com/en-US/apis/management/sources), [assets](https://docs.imgix.com/en-US/apis/management/assets), [purges](https://docs.imgix.com/en-US/apis/management/purges), [reports](https://docs.imgix.com/en-US/apis/management/reports), [secure assets](https://docs.imgix.com/en-US/getting-started/setup/securing-assets), [URL blueprint](https://github.com/imgix/imgix-blueprint).
