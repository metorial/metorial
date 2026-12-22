# Contentful GraphQL API

Five read-only tools: `query_content`, `preview_content`, `introspect_schema`, `list_content_types`, and optional-CMA `list_spaces`. Delivery queries use the CDA token; preview queries require the separate CPA token and explicit native `preview: true` arguments. The query and variables are not rewritten. `operationName` selects a query in a document containing several operations; mutations and subscriptions are refused.

Content and schema calls accept `spaceId` and `environmentId`. A previously stored connection space remains a fallback. New connections do not require an opaque space ID during setup. `list_spaces` discovers IDs/names through `GET /spaces` with the optional CMA token, using native offset or cursor paging. This inventory reflects management-token account access, not delivery/preview key scope. Without CMA, choose the space and environment authorized by the delivery/preview key in Contentful API-key settings.

GraphQL requests target `/content/v1/spaces/{space}/environments/{environment}` at `graphql.contentful.com` or `graphql.eu.contentful.com`. The complete JSON payload, including variables and operation name, must fit within 8 KiB. Provider schema validation, native cost limits and plan restrictions still apply. This integration does not implement automatic persisted queries or cross-space authorization headers.

Native offset collections use `skip`/`limit` and may provide totals. Native `CursorCollection` fields use `pageNext`/`pagePrev` and `pages.next`/`pages.prev`; filters stay fixed across pages except limit. Cursor strings remain unchanged. Partial GraphQL data/errors remain visible without claiming a complete result. Introspection refuses incomplete/error responses instead of producing an empty schema.

Queries can resolve configured external references and consume API quota. Asset URLs remain provider metadata. No content mutations, media downloads, identity claims, webhook registration or cleanup operations are exposed. Tokens remain secret and are never included in discovery results.

## Asset publication callback

The `asset_events` group polls every 15 minutes for `asset_published`. Select a space that the existing CDA key can read and the exact environment ID, not an alias (defaults to the connection environment). The poll uses the connection's region and only the CDA key. There is no webhook, CMA/CPA requirement, or added grant.

The mapped type is `asset.published` and the output is `{"assetId":"KTsF62Q4gg60q6WCsWJw8","spaceId":"example-space","environmentId":"master","publishedAt":"2026-09-09T08:49:33.501Z"}`. The event and deduplication IDs are the JSON tuple `[region, spaceId, environmentId, assetId, publishedAt]`. One asset that is republished with a later publication timestamp has a different ID.

The first successful poll records the start time without emitting historical assets. Subsequent polls use `assetCollection` with `preview: false` and a half-open `sys.publishedAt` window of at most one hour, ending at least one minute before polling. A single response must prove the full window was read: at most 1,000 assets, consistent collection counts, and no duplicate or out-of-scope assets. On a counted overflow, each retry halves the window from the same start, down to one millisecond. If four reads overflow in one poll, the next poll resumes with the reduced upper bound and the same start. A complete window advances to its exclusive end and clears the retry bound. Query errors, inconsistent results and overflow at one-millisecond precision do not advance the start. If one millisecond remains saturated, recreate the callback to resume from the current time without replaying missed publications.

Enable this callback only where polling checkpoints persist between invocations. This is a view of current delivery content, not a publication history: no pre-activation backfill, drafts, entries, unpublishes or deletions are emitted. Multiple publications between observations can coalesce; assets removed or not visible in time can be missed.

Callback references: [root collections and system fields](https://www.contentful.com/developers/docs/references/graphql/schema-generation/), [collection arguments](https://www.contentful.com/developers/docs/references/graphql/collection-fields/), [publication-date filters](https://www.contentful.com/developers/changelog/number-and-date-comparison-filters-for-sys-properties/).

Official references: [GraphQL API](https://www.contentful.com/developers/docs/references/graphql/overview/), [GraphQL errors](https://www.contentful.com/developers/docs/references/graphql/graphql-errors/), [authentication](https://www.contentful.com/developers/docs/references/authentication/), [space discovery](https://www.contentful.com/developers/docs/references/content-management-api/spaces/get-all-spaces-an-account-has-access-to/).
