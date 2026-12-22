# Fireberry Integration

Fireberry provides a customizable CRM for sales, marketing, and service, with standard and custom object types.

## Authentication

Use the personal API Access Token (TokenID) under Profile > Account Security > API Access Token. Record and query requests send this token in the `tokenid` header to `https://api.fireberry.com/api`. Metadata requests include the same token as the `tokenid` query parameter required by `https://api.fireberry.com/metadata`. Access follows the user's Fireberry permissions.

## Supported tools

- Record CRUD: `create_record`, `get_record`, `update_record`, and `delete_record` work with standard and custom object system names or object numbers expressed as strings.
- Record discovery: `list_records` and `get_related_records` support pages of up to 50 records and page numbers up to 10. Related record system names are resolved through object metadata.
- Legacy search: `query_records` retains its existing string-based filtering interface and 50-record/10-page limits. Object system names are resolved to the numeric object codes required by the API.
- Structured search: `query_records_v3` supports typed condition groups, related fields, multi-field sorting, relative date values, grouping, and `SUM`, `COUNT`, `MIN`, and `MAX`. Page sizes range from 1 to 500; use `isLastPage` to determine whether to fetch another page.
- Metadata: `list_objects`, `list_object_fields`, `get_field_metadata`, and `get_picklist_values` discover the CRM schema and valid picklist values.

For grouped queries, all selected fields without an aggregation function and all sort fields must appear in `groupBy`. Date-period grouping applies only to Date and DateTime fields.

## Events

### Account polling

Enable `account_created` or `account_updated` in the `accounts` group using
a personal API token that can read accounts. No automation needs to be set
up in Fireberry. Polling uses the [structured query API’s date filters and
pagination](https://developers.fireberry.com/docs/queries-v3) so events are
limited to records the token can read.

The source checks at 15-minute intervals and observes records from activation,
without replaying historical data. It requires saved checkpoints. It reports
record snapshots, not deletions or every intermediate edit. Account-ID sorting
and an exclusive ID filter let it resume within a date window without skipping
records when other records move out of the window. Each run uses at most
twelve requests of up to 500 records. Unfinished windows resume in the next
run; failures do not advance the checkpoint. An account ID, change type, and
timestamp identify each event. Sample output: `{"accountId":
"0de044c7-8cb1-4753-a385-02316773896b","name":"Anna","change":"created",
"occurredAt":"2026-03-01T10:00:00Z"}`.

### New-contact automation

`contact_created` in the `contact_automation` group uses a [webhook automation](https://www.fireberry.com/articles/webhook-automations).
The receiving connection needs Users read permission to identify its API user
and record-level read permission for the desired contacts. Complete receiver
setup with the Fireberry user GUID and a unique 64-character hexadecimal
secret. Restrict the registration to that connection. A Fireberry
administrator then activates a **Contact is created** automation with the
provided HTTPS URL, a static `X-Webhook-Secret` header, and a JSON body
containing only the current contact’s ID. Restrict access to the automation’s
configuration to trusted administrators; users who can read the header know
the secret. See Fireberry’s [role and sharing permissions](https://www.fireberry.com/articles/managing-role-permissions)
and [field-reference picker](https://www.fireberry.com/articles/field-references).
Deactivate or remove the automation to stop delivery.

The receiver checks the header, matches the saved user to the identity
resolved with the connected token, and fetches the contact using that token.
It does not deliver a contact the token cannot read. Output looks like
`{"contactId":"386d8484-26a0-4689-bb7b-0726dae13054","firstName":"Anna"}`.
The contact ID identifies the event; repeated deliveries deduplicate within
24 hours. Fireberry does not document request signing, timestamps, or retry
guarantees for automation deliveries.

## Provider references

- [Quick Start and authentication](https://developers.fireberry.com/docs/quick-start)
- [Record CRUD and metadata](https://www.fireberry.com/articles/getting-started-with-rest-api)
- [Metadata authentication](https://developers.fireberry.com/reference/get-all-objects)
- [Related records](https://developers.fireberry.com/reference/get-related-records)
- [Legacy query endpoint](https://developers.fireberry.com/reference/query-request)
- [Structured query endpoint](https://developers.fireberry.com/reference/query-request-v3)
- [Structured query guide](https://developers.fireberry.com/docs/queries-v3)

## Verification scope

This refresh was checked locally against the documented API contracts. Authenticated provider behavior was not verified live.
