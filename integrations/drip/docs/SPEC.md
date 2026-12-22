# Drip API coverage

Current official reference: https://developer.drip.com/

The integration uses fixed HTTPS `api.getdrip.com` REST v2 and Shopper Activity v3 routes. Authentication supports personal-token Basic auth and public OAuth Bearer tokens with the documented public scope. OAuth authorization/exchange remains on `www.getdrip.com`; the provider documents nonexpiring tokens rather than a refresh flow.

Account discovery and user identity are read-only. Account operations accept an optional discovery-derived account input, falling back to saved settings for existing connections. Subscriber CRUD, tags, opt-outs, campaign/workflow control, event recording and existing collection keys retain their schemas. Additional tools expose current user, campaign memberships, segments, email metrics and single-email broadcast management (draft create/update, audience by segment, test send, schedule/unschedule, soft delete).

Requests use bounded timeouts and reject redirects. Failures expose validated status plus Drip's documented error code, attribute and message fields, without retaining other upstream credential/body/configuration state. Required resource collections and synchronous completion responses are checked. Optional null resource fields are omitted without fabricating IDs or missing data. User-defined custom-field values retain their types.

Campaign, workflow, broadcast and subscriber/event collection responses expose pagination when supplied. Sorting uses `sort`/`direction`. Conversion paging selectors remain accepted for compatibility but are not documented provider capabilities. Form headlines map from `headline`.

Shopper activity uses the single-record routes and returns the queued request ID. The tools expose acceptance and optional partial errors while leaving completion unconfirmed. Existing currencyCode maps to `currency`, address ZIP fields to `postal_code`, and product variants default to product IDs only for a one-variant product as documented. No status endpoint, history deletion, cancellation, catalog readback or refund guarantee is invented.

Private verification requires a dedicated synthetic account and independently matched user/account identity. Subscriber writes, retained events, automation state and shopper/catalog effects have separate explicit fixture gates. Every disposable subscriber uses exact run identity and preregistered cleanup. Controlled automation state is restored to paused; shopper fixtures are retained while queued effects may remain unresolved.

## Subscriber events

Enable `subscriber_created` using [OAuth or a personal API token](https://developer.drip.com/index.html#authentication).
The trigger discovers accessible [accounts](https://developer.drip.com/index.html#list-all-accounts)
and polls the [subscriber creation-date window](https://developer.drip.com/index.html#list-all-subscribers)
every 15 minutes. It emits `subscriber.created`; the event ID combines account
and subscriber ID. Example: `{"accountId":"9999999","subscriberId":"z1togz2hcjrkpp5treip","email":"john@example.com","status":"active","createdAt":"2013-06-21T10:31:58Z"}`.

No history is emitted on activation. Polling allows two minutes for
visibility and reads up to 20 pages per run. It resumes the same window
until all its still-accessible accounts have been scanned; newly accessible
accounts join the next window. Drip's numbered pages are not a snapshot:
records removed during a scan can shift page boundaries and cause misses.
Records visible only after their window closes can also be missed. Status is
the value at read time. Drip's
[webhook lifecycle](https://developer.drip.com/index.html#webhooks) and
[delivery events](https://developer.drip.com/index.html#webhook-events)
do not document a way to verify incoming deliveries.
