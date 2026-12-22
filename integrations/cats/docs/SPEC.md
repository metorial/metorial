# CATS integration

The integration uses the [official CATS API v3](https://docs.catsone.com/api/v3/) with an API key in the `Authorization: Token …` header. Create a key in CATS Administration settings. The connected site is checked during authentication and is available through `get_site`.

## Capabilities

- Candidates: create, get, update, delete, list, keyword search, and structured filtering.
- Companies and contacts: create, get, update, delete, keyword search, and structured filtering. An omitted search query lists records.
- Jobs: create, get, update, delete, keyword search, structured filtering, status discovery, and status changes.
- Pipelines: create, get, list, change status or rating, and delete. Discover workflow and status IDs before applying a status.
- Activities: log calls, emails, meetings, text messages, and other activities; retrieve or list activity records. Calls map to `call_talked` and text messages to `text_message`.
- Tasks: create, retrieve, update, list, and delete; assign users and link records. Priority 1 is lowest and 5 highest.
- Tags: list site tags, retrieve all record tags, append existing tags, or explicitly replace record tags.

## Contracts and behavior

All existing tool keys and schema field types remain available. Existing numeric inputs remain numbers. `ownerId`, `companyId`, and location fields retain their historical optional schema shape; create calls validate the required provider relationships before sending a request. Find owners with `list_users` and companies with `search_companies`.

Job location inputs map into `location`; `orderId` maps to the provider's external requisition identifier. Partial updates read the current provider-required fields before sending PUT: candidate first and last names; company name and owner; contact first and last names, owner, and company; job title, company, and location. Explicit supplied values take precedence over current fields. The old `isActive` job input is retained but rejected with guidance to choose an explicit status through `list_job_statuses` and `change_job_status`, because CATS does not document a writable job `is_active` property.

`manage_tags` resolves exact existing tag titles into the API's ID objects. Unknown or ambiguous names fail before changing tags. `replace` uses POST for every resource type; an explicit empty `tagNames` array clears the tags. Omitting tag names does not clear them.

New record identifiers are read from the creation response or its `Location` header. Missing required record IDs and malformed list envelopes produce an actionable error. Dates use the provider's `date_created`, `date_modified`, and task `date_updated` fields. Optional typed projections omit null values; detail and discovery `raw` responses retain actual null values, including nullable job salary and external ID fields. Existing arbitrary address and HAL-link fields retain their schema and null values. API-key echoes and authentication values in returned URLs are redacted.

Creating a pipeline with an initial status, or creating a task with a completion flag, requires a follow-up update. A failure reports the already-created ID so it can be inspected before retrying. Explicit pipeline trigger selection reads the workflow status's complete trigger list; CATS enforces required triggers.

## Verification scope

Static package build, scoped formatting/lint, registration, and recursive schema compatibility are checked locally. Provider operations, tenant permissions, and runtime behavior require separate live verification.

## Record events

Turn on **WebHooks** in **Administration → Integrations** with a plan that
supports it, connect a CATS v3 API key, and enable the `record_events` group.
The integration finds the connected site and creates and removes its webhook
subscriptions automatically. Each provider subscription covers one event type.

| Trigger | Provider event types |
| --- | --- |
| `candidate_changed` | `candidate.created`, `.updated`, `.deleted` |
| `job_changed` | `job.created`, `.updated`, `.deleted`, `.status_changed` |
| `contact_changed` | `contact.created`, `.updated`, `.deleted`, `.status_changed` |
| `company_changed` | `company.created`, `.updated`, `.deleted`, `.status_changed` |
| `activity_changed` | `activity.created`, `.updated`, `.deleted` |
| `user_changed` | `user.created`, `.updated`, `.deleted` |
| `pipeline_changed` | `pipeline.created`, `.deleted`, `.status_changed` |

Example output: `{"event":"pipeline.status_changed","recordId":664681364,"previousStatusId":1343445,"newStatusId":1262311}`.
The output also includes links and embedded records when CATS supplies them.
The event type plus the signed `X-Request-Id` identifies the delivery. CATS
doesn't publish a signed delivery timestamp or a retry-ID guarantee. Bulk
changes can produce one notification per record, and CATS can disable a hook
after 50 consecutive errors in 30 minutes. CATS caps API calls at 500 per
rolling hour; installing 24 subscriptions takes a create and read per event.
`candidate.status_changed` is
shown in an API example but isn't listed as a subscribable event in the
create endpoint; it is not registered.

When a create response lacks a usable webhook ID, the integration checks a
complete, authenticated webhook list for the exact registration URL and event
type. The registration URL contains a unique marker so an older or unrelated
hook cannot be selected. If the match is ambiguous, not yet visible, or the
list cannot be read in up to 25 pages (2,500 hooks), automatic recovery cannot
confirm ownership. Inspect the marked endpoint in CATS before retrying or
removing a possible leftover hook. Cleanup checks all hooks that returned
`404` against one bounded list scan and leaves unverified removals retryable.

See the [CATS v3 webhook reference](https://docs.catsone.com/api/v3/#webhooks)
and [provider setup guide](https://help.catsone.com/article/204-webhooks).

## Official references

- [API conventions and authentication](https://docs.catsone.com/api/v3/#authentication)
- [Candidates](https://docs.catsone.com/api/v3/#candidates)
- [Jobs](https://docs.catsone.com/api/v3/#jobs)
- [Pipelines and workflows](https://docs.catsone.com/api/v3/#pipelines)
- [Tasks](https://docs.catsone.com/api/v3/#tasks)
- [Site identity](https://docs.catsone.com/api/v3/#site)
- [Tags](https://docs.catsone.com/api/v3/#tags)
