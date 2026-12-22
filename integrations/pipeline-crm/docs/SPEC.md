# Pipeline CRM specification

Pipeline CRM is a sales CRM for deals, people, companies, notes, and calendar tasks and events.

## Authentication

Connect with an API token from your profile's API tokens page, or with the existing API Key and App Key method. API tokens do not require an app key. A read-only token supports retrieval and discovery; writing tools require a read-write token. API-token availability depends on the account rollout.

Requests use `Authorization: Bearer <credential>`. Legacy API-key connections also send the `app-key` header. The API base URL is `https://api.pipelinecrm.com/api/v3/`.

## Available workflows

- Create, retrieve, search, update, and delete deals, people, and companies.
- Add notes, list notes for CRM records, retrieve or edit existing notes, and delete notes.
- Create, list, update, and delete calendar tasks and events; complete or reopen tasks.
- Discover account users, deal stages, event categories, lead sources, and custom field labels.
- Read and write custom field values, and retrieve the authenticated user's identity.

List tools return one page at a time with total counts and page counts. Metadata discovery tools collect every page. Configured loss reason names are resolved to IDs when updating a deal; a loss reason ID can also be supplied directly.

## Official reference

[Pipeline CRM API documentation](https://app.pipelinecrm.com/api/docs) and [OpenAPI specification](https://app.pipelinecrm.com/openapi.json).

## Triggers

`deal_created`, `deal_updated`, and `deal_deleted` receive signed
[Pipeline CRM automations](https://app.pipelinecrm.com/llms/automations.md).
An account administrator enables request signing in the app, creates a
separate automation and secret for each desired change, and uses the same
administrator connection and callback URL for those automations. Complete
callback setup before testing and activating them. Use the automation
controls to rotate secrets, disable delivery, or remove automations.

The signed `webhook-id` identifies retries of the same delivery. Each attempt
must have a timestamp within five minutes; deliveries can arrive out of
order. Pipeline CRM retries failures for roughly a day. The automation
plan and origin of the record change determine which changes are sent;
automations can't trigger other automations. The `deal` snapshot and
`actorId` can be `null`; updates may include old/new field values.

Example update output:

```json
{"dealId":4521,"timestamp":"2026-09-03 14:22:07","actorId":13,"deal":{"id":4521,"name":"Acme Corporation - Q4 renewal","deal_stage_id":4},"changes":{"deal_stage_id":[3,4]}}
```
