# Prismic

Read structured repository content, manage custom types and shared slices, transfer media assets, and create or replace migration drafts. The integration exposes 20 tools: the original 18 keys plus exact shared-slice reads and media downloads. It does not publish documents or releases.

Configure the repository subdomain, such as `my-repository`, rather than a URL. Content reads use the repository Content API access token; an empty token remains valid for a public repository. Custom types, shared slices and media use a generated Write API bearer token. Migration uses the configured migration token, with the Write API token as a fallback. Current provider documentation uses generated tokens. The existing email/password method remains available for compatibility with the historical login contract; current availability and account verification requirements were not verified live.

Call Get Repository Info to discover exact type IDs, language IDs and refs. Query Documents uses native predicates, integer page sizes from 1 to 100, and either numbered pages or an `after` cursor. Get Document identifies one exact ID or a UID/type/language combination. Returned API links omit the configured access token.

Custom-type and shared-slice updates replace their complete models; preserve fields you intend to keep. Successful writes are read back independently, including native 204 model updates. Exact IDs come from the corresponding list tools. Deletion is irreversible.

List Assets follows the native cursor and `limit` contract. Upload Asset preserves the URL input, transfers real multipart bytes, and accepts at most 4 MiB from a public HTTPS source with public IPv4 resolution, no redirects, credentials or custom port. This is a conservative tool limit below provider limits. Tag names must already exist uniquely in the media library; missing or ambiguous names are refused before upload. Metadata writes use native tag IDs and exact readback. Download Asset prepares the exact asset's provider URL without inventing expiry or renewal metadata.

Migration documents remain drafts. Create requires an explicit language unless the repository has exactly one. Update replaces all data and requires explicit replacement tags, including an empty array to clear them; type, language and alternate-language association cannot be changed through the native update endpoint. The current provider SDK can publish a migration release, but that capability is outside these tools. No draft read/delete endpoint is invented.

## Repository events

A repository administrator configures delivery in **Settings → Webhooks**. Generate a unique 32-byte random hexadecimal secret and use it in the connection credentials, callback setup, and Prismic webhook. Use the same repository subdomain in the connection and callback setup. Complete callback setup before saving or testing the dashboard webhook URL. Disable or delete the hook in Prismic when no longer needed. [Prismic webhooks](https://prismic.io/docs/webhooks) · [CLI permissions](https://prismic.io/docs/cli#authenticate-in-scripts-and-ci-workflows)

`pages_changed` reports page IDs on publish or unpublish; Prismic sends the same shape for both. `releases_changed` reports added, updated, or deleted release metadata. One delivery can match both triggers. Example: `{ "id": "<delivery digest>", "repositoryName": "my-repo", "masterRef": "X6qn-RIAACMAVge1", "documents": ["X6LcjhAAAB8AUJwb"] }`. Release-only deliveries can omit `masterRef`.

Prismic echoes the shared secret in the payload and supplies no signed timestamp or event ID. The secret is excluded from outputs; identical deliveries have the same digest and are deduplicated for 24 hours. Non-200 responses are retried every ten minutes up to five times; Prismic disables hooks after five consecutive failures. Deliveries are not backfilled.

Private tests are active and fixture-gated. Controlled writes require an isolated repository, exact credential/configuration binding, independent complete native ownership/state proof, no concurrent changes or automation, and retained-effects acknowledgment. Model/media test resources require explicit retention and manual UI reconciliation; private permanent-delete scenarios are gated because editor-draft disuse cannot be independently inventoried. The migration scenarios additionally require a readable Content API release ref, accepted retained drafts and manual UI reconciliation. No provider calls or resource changes were made during this refresh; offline evidence does not establish live acceptance.
