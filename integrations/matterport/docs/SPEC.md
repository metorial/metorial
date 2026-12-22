# Matterport integration

Connect with a Matterport API Token ID and Token Secret, or an invitation-only Commercial Partner OAuth application. OAuth token requests use form encoding and preserve rotating refresh tokens.

The Model API endpoint is `https://api.matterport.com/api/models/graph`. Available tools search models with cursor pagination; read and update details, activation and visibility; list floors; create, read, update and delete annotation tags; retrieve floorplans, purchased bundles and panoramic images; purchase bundles; inspect dimensional data; and read notes and paginated comments. Purchases may incur charges. Asset and dimensional availability depend on the subscription and purchased add-ons. Existing URL and raw metadata fields remain available. Download links are renewed using the provider expiry when supplied.

Folder administration, account/user/role management, import/reconstruction, geographic coordinate editing, and views/layers are outside this integration's registered tool surface. The Model API has no current-user query; account and user administration use the separate Enterprise-only Account API.

## Events

The `model_activity` polling group supports API Token and Commercial Partner OAuth connections with permission to search models. `model_created` and `model_updated` emit `model.created` and `model.updated` respectively with ID `<modelId>:<action>:<occurredAt>` and output such as `{"action":"created","modelId":"mTB9g63F7dY","name":"Example Space","state":"active","occurredAt":"2026-12-01T00:01:00.000Z"}`. It uses [Model API search](https://developers.matterport.com/api/model/queries/) every 15 minutes. A watch requires durable state; it begins at activation and rechecks an hour of overlap. Each poll reads up to eight pages of 250 models and can deliver events as it goes. If more pages remain, the next poll resumes the same search window from the saved cursor. Search snapshots expose only the latest modification and cannot recover intermediate changes, deleted models, or indexing delays beyond the overlap. Sandbox API tokens do not see real models.

The automatic `model_webhooks` group requires a Matterport Enterprise subscription, the account Webhooks feature unlock, a Developer Tools license, and a Matterport Developer API token. It creates an organization-level version 2 callback and removes it when no longer needed. The existing OAuth method is for model access and does not enable these webhooks. Available trigger keys are `webhook_model_activation_state_changed`, `webhook_model_bundle_updated`, `webhook_model_created`, `webhook_model_deleted`, `webhook_model_details_changed`, `webhook_model_processed`, `webhook_model_restored`, `webhook_model_transferred_in`, `webhook_model_transferred_out`, and `webhook_model_visibility_changed`. Each emits `model.<provider event type>` with ID `<modelId>:<version>:<provider event type>:<timestamp>` and output such as `{"modelId":"mTB9g63F7dY","version":"42","occurredAt":"2026-12-01T00:02:00Z","change":{"status":"succeeded"}}`. The callback uses per-endpoint Basic credentials over HTTPS, and events must include the saved webhook identity. Matterport does not document raw-body signatures or retry timing; deliveries more than 24 hours old or five minutes in the future are not accepted. The [v2 webhook reference](https://developers.matterport.com/webhooks/) describes the event-specific `change` fields. A processed model may still be pending activation.

If Matterport [reports `not.found`](https://developers.matterport.com/api/#error-codes) during removal, the callback is only considered removed after an authorized listing for the same organization confirms it is absent.

References:

- [Model API overview](https://matterport.github.io/developer-docs/api/model/overview/)
- [Sample queries](https://matterport.github.io/developer-docs/api/model/samples/)
- [Models search](https://matterport.github.io/developer-docs/api/model/queries/)
- [OAuth](https://matterport.github.io/developer-docs/oauth/model-api/)
- [Ordering add-ons](https://matterport.github.io/developer-docs/api/model/ordering-addons/)
