# <img src="logo.svg" height="20"> Exa

Use Exa for web search, page content, similarity discovery, answers, and structured Websets. API keys are sent only to `https://api.exa.ai` through `x-api-key`; redirects are refused. Team context identifies the connected Exa team.

Search and content operations can consume credits. Webset searches and enrichments retain state, and monitors create recurring billable activity. A failed receipt can follow a successful effect. Inspect the exact native resource before retrying. Cancellation and deletion cannot guarantee refunded credits or erased history.

Websets use native IDs and cursor pages. Item URLs come from native properties, enrichment results retain their native array/null values, and the historical enrichment map is keyed by native enrichment ID. Title and external ID can be absent. Current updates support title and metadata; changing external ID is refused. Monitor creation requires a search count and a supported five-field schedule; the historical refresh input is retained with actionable refusal.

Exa retired its Research API. The historical Research tools remain available to saved workflows and return a retirement error. Use Web Search with `searchType: "deep"` for new searches, or Exa Agent directly for new asynchronous research. See [Exa’s migration guidance](https://exa.ai/docs/reference/deprecations#research-api).

Historical Webset export routes are retained as unverified compatibility: their presence in this integration is not evidence of current provider availability. They return validated legacy metadata only; file ownership, expiry, delivery and renewal are unverified. Use Exa directly for files until a current native contract is established.

## Websets events

Enable the desired Websets trigger with an API key that has access to Websets and can manage team webhooks. One webhook is installed automatically for the connected team, covers all of its Websets, and is deactivated when the last subscriber is removed. No Exa dashboard setup is required.

Choose Webset lifecycle, search, item, import, monitor, or export events. Each delivery gives the Exa event ID and type, timestamp, resource ID and type, and the original resource fields. For example, `webset.idle` can return `eventId: "evt_123"`, `resourceId: "ws_456"` and `resource.status: "idle"`. Use `eventId` to deduplicate; duplicate suppression lasts 24 hours. Exa expects acknowledgement within 10 seconds, retries up to 20 attempts, and keeps events in its API for 60 days; triggers do not backfill that history. See [Exa event types](https://exa.ai/docs/websets/api/events/types). Live delivery has not been verified.

## License

This integration is licensed under [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).
