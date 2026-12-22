# Logo.dev specification

## Authentication

Configure a secret key (`sk_...`) for API requests. It is sent server-side as an `Authorization: Bearer` header to `api.logo.dev`. Configure the optional publishable key (`pk_...`) to use `get_logo_url`; this key belongs in the CDN URL's `token` parameter and is safe to embed in a website or application. Each key works only on its own host.

The publishable key can be omitted for search, profiles, and image downloads. CDN display URLs require it. If domain restrictions are enabled, the displaying application must send an allowed `Referer` header. API keys do not use OAuth or token refresh. There are no connection-level resource IDs.

## Tools

| Tool | API and behavior |
| --- | --- |
| `get_logo_url` | Builds an `img.logo.dev` display URL by domain, ticker, crypto symbol, ISIN, or company name. Supports JPG, PNG, WebP, size, width, height, light/dark theme, greyscale, retina, monogram/404 fallback, and redirect handling. Requires the publishable key. |
| `search_brands` | Calls `GET /v2/search`, returning names, domains, and display URLs. Existing `strategy` maps to the provider's `method`; the existing typeahead default is retained. Optional `limit` accepts 1–25, default 10. |
| `lookup_brand` | Calls `GET /v2/brands` with exactly one identifier, or `GET /v2/brands/{id}` for a stable brand ID. Returns the profile, colors, socials, logo/brandmark/banner metadata, and request metadata. Uses `nosubscribe=true` to avoid automatically creating a webhook subscription. |
| `download_brand_image` | Calls `GET /v2/brands/logo` or `/v2/brands/brandmark`, then provides the signed file for download with its actual metadata. Supports JPG, PNG, WebP, size, and light/dark theme; PNG is the download default. |
| `describe_brand` | Deprecated legacy `GET /describe/{domain}`. Retains its original input/output contract and invocation handler for accounts already enabled for Describe. Use `lookup_brand` for current profiles. Missing data needed by its legacy output is reported as an error. |

Tool groups separate Logo CDN, Brand API, and Search API. Search and brand requests consume API credits. Legacy Describe is restricted to enabled accounts. No suitable public account/profile/self endpoint is documented, so the integration does not invent an identity tool.

## Images and status handling

CDN URLs are for displaying images. Use `download_brand_image` when a file is needed for storage, documents, email, or processing. CDN images are not downloaded to build a separate copy.

A download uses the provider's signed asset URL, with the selected rendering parameters. Signed URLs expire at the actual provider `expires_at` value. Download links are renewed before expiry using the returned stable brand ID, image kind, and rendering options; credentials are never stored in the renewal reference. New download outputs contain image metadata rather than a signed URL or file contents. The legacy Describe logo URL remains unchanged for compatibility.

A ready v2 response returns its actual profile or image. A `202` returns `not_indexed` with retry guidance. Retry after `metadata.pending.retry_after_seconds` and stop after `expires_in_seconds`. A documented `404` lookup miss returns `not_found`; image misses can also mean the brand lacks a logo or brandmark. Other API errors retain provider messages and error codes. Malformed required response data is an error, without invented IDs, statuses, descriptions, or timestamps.

CDN sizing uses whole pixels up to 800; retina doubles the rendered resolution. The dark theme requires PNG or WebP. Commercial use on the free plan may require Logo.dev attribution. The provider exposes webhook management and a separate private-beta Transaction API; neither is implemented here.

## Events

The `brand_events` group automatically creates an HTTPS endpoint on a paid team when callbacks are enabled with a secret key that can manage webhooks. Logo.dev requires the team owner or admin role to create and delete endpoints. Endpoint and brand subscription caps depend on the plan. Removing the event setup deletes its endpoint, not existing brand subscriptions. If the original key is retired, use a valid key for the same team or remove the endpoint in the Logo.dev dashboard.

- `brand_updated` emits `brand.updated` when a subscribed brand changes. Output: `{"eventId":"evt_example","occurredAt":"2026-09-27T12:00:00Z","brandId":"brand_example","changedAttributes":["logo","logo.etag"]}`. Create subscriptions separately with the documented `PUT /v2/brands/{id}/subscription` route or by using the provider's automatic subscription setting and a lookup that does not opt out. This integration's read-only brand lookups do not subscribe.
- `brand_indexed` emits `brand.indexed` when a lookup that returned `202` with `metadata.pending.webhook=true` settles. Output: `{"eventId":"evt_example","occurredAt":"2026-09-27T12:01:00Z","requestId":"request_example","status":"ready","brandId":"brand_example","resolution":{"type":"domain","value":"example.com","method":"direct","context":{}}}`. `brandId` is `null` for `not_found`.

The provider event ID is the delivery's deduplication key and mapped event ID. The endpoint verifies Svix signatures using its own provider-issued secret and a five-minute timestamp window. The [provider event reference](https://www.logo.dev/docs/webhooks) describes delivery, subscription behavior and limits. If rotating the signing secret in the provider dashboard, recreate the event registration to load the new secret before the old one stops working.

## Official references

- [Documentation index](https://www.logo.dev/docs/llms.txt)
- [Current OpenAPI](https://www.logo.dev/docs/openapi.json) and [retired v1 OpenAPI](https://www.logo.dev/docs/openapi-v1.json)
- [API keys](https://www.logo.dev/docs/platform/api-keys)
- [Brand profiles](https://www.logo.dev/docs/brand/introduction)
- [Search](https://www.logo.dev/docs/brand-search/introduction)
- [Logo downloads](https://www.logo.dev/docs/api-reference/logos/get-a-logo) and [brandmark downloads](https://www.logo.dev/docs/api-reference/logos/get-a-brandmark)
- [Self-hosting](https://www.logo.dev/docs/platform/self-hosting) and [errors/status codes](https://www.logo.dev/docs/platform/errors)
