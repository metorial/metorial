# Benchmark Email Classic

This integration connects to Benchmark Email Classic REST API v3 at `https://clientapi.benchmarkemail.com` using an Admin API token in the `AuthToken` header. It does not connect to the separate newer Benchmark Email API at `api.benchmarkemail.io`.

## Available capabilities

- Discover campaigns, retrieve their content, create and update campaigns, delete campaigns to Trash, schedule delivery, and duplicate existing campaigns.
- Read aggregate campaign metrics and contact-level opens, clicks, bounces, and unsubscribes.
- Discover, create, update, and delete contact lists; retrieve list descriptions, active contact counts, and custom-field labels.
- List, add, update, and remove contacts within a list. Optional contact searches accept a field and match type. Active contacts exclude unsubscribes and hard bounces.
- Retrieve the connected account's client ID, contact email, name, login, company, status, and plan name.

Campaign writes use a `Detail` envelope. Contact and list writes use a `Data` envelope. Successful operation statuses can be the string `"1"`; errors are surfaced with provider details. Created campaign, list, and contact IDs come from `Response.Data.ID`. Account profile fields are returned directly under `Response`.

The existing `send_campaign` actions `draft` and `resend` remain available for compatibility, but their endpoints are absent from the official REST API v3 collection and require provider verification. Named campaign status-code filters also require verification; the official collection does not document a complete status-code map. Contact custom-field values are returned only when included by the provider's contact-list response.

## Contact list events

Select one Classic contact list using the list picker. `contact_detected` (`contact.detected`) reports contacts that become visible between successive 15-minute snapshots using [REST API v3](https://developer.benchmarkemail.com/). It emits no initial backfill and requires saved polling state. The API filter excludes unsubscribed and hard-bounced contacts. Contacts added and removed between scans are not seen; a reappearing contact can create a new event. Filtered lists over 1,000 contacts or scans without a consistent result fail without advancing the checkpoint. The [Classic webhook](https://kb.benchmarkemail.com/en/webhooks-in-benchmark-email/) has no documented delivery verification and isn't used.

Example output: `{"id":"<event-id>","listId":"15242968","contactId":"2039133643","email":"member@example.org","createdDate":"Oct 14, 2017"}`. The ID is derived from the account, list, contact, and scan revision; retrying the same transition yields the same ID. The date is the contact's creation date as reported by Benchmark, not the time it became visible.

## Official references

- [REST API v3 documentation](https://developer.benchmarkemail.com/)
- [Official REST API v3 Postman collection](https://github.com/BenchmarkEmail/RESTful-API-v3/blob/master/Postman%20Collections/Benchmark_Email_API_-_Public_V3.0.0.json)
- [API data models](https://ui.benchmarkemail.com/models.htm)
- [Benchmark platform API overview](https://www.benchmarkemail.com/features/api/)
