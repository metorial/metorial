# Basin Integration Specification

## Authentication

Use a Basin Account API Key from Account Settings → API Settings. Requests use `Authorization: Token YOUR_API_KEY` with the REST API at `https://usebasin.com/api/v1`. REST API access requires a Growth, Pro, or Agency plan. Form API Keys have access only to their form and cannot support account-wide management.

## Supported workflows

- Forms: list, retrieve, create, update, and delete endpoints. AJAX configuration maps to `use_ajax`; email notification subjects map to `notification_subject`. CAPTCHA choices `hcaptcha`, `recaptcha`, `turnstile`, and `none` map to the documented protection flags. Form submission URLs use the returned endpoint URL or form UUID.
- Submissions: list with status, query, order, date-range, and page filters; retrieve submitted fields and metadata; change spam, read, or trash state; delete; re-queue outbound webhooks.
- Projects: list, retrieve, create, rename, and delete projects used to organize forms.
- Domains: list account domains.
- Outbound webhooks: list, retrieve configuration and delivery failures, create, update, and delete. Webhook delivery can be re-fired for one or more submissions.

Existing inputs, tool keys, and output types are preserved. Resource IDs and pages must be positive whole numbers. Lists retain support for bare arrays and the existing `items` or resource-named envelopes. Invalid response structures and API failures return actionable errors.

## Limits

Form Studio fields, themes, Lead Agent tags and rules, and hosted site management are not exposed by these tools. Legacy Form.io form views are a separate resource and are not treated as Form Studio schemas. File attachment entries returned with a submission are metadata; this integration does not download or upload files. Notification recipients may need verification in Basin before receiving submissions. Account access and plan restrictions are enforced by Basin.

## Events

Enable `form_submissions` with a Basin Account API key on a plan with REST
access and signed custom webhooks. On the chosen Basin form, create a
dedicated [custom webhook](https://docs.usebasin.com/integrations/webhooks/#custom-webhook-template)
with the temporary URL shown during setup. Configure `application/json`
and the template below, then enter the webhook's signing secret, numeric
form ID, and endpoint ID after `/f/` from `list_forms`. Finish setup before
replacing the temporary URL with the final URL or testing delivery. Keep
spam delivery off and remove the hook from Basin when you stop using it.

```json
{"form_id":"{{form_id}}","submission_id":"{{self_id}}"}
```

`submission_received` emits `submission.received`. Both setup IDs must
match the same form listed by the connection, and the submission is read
back by ID with that connection's API key before its fields are returned.
Records no longer readable or in the inbox are not emitted. Submission
readback does not mark a record as read. For example:

```json
{"formId":1,"submissionId":123,"createdAt":"2026-01-15T12:05:00Z","fields":{"name":"Example Name","email":"example@example.com"}}
```

The [signed delivery](https://docs.usebasin.com/integrations/webhooks/#webhook-signing)
binds the form and submission IDs to the raw request body.
[Merge tags](https://docs.usebasin.com/email-notifications/templates/#other-merge-tags)
keep the IDs stable across redeliveries. Basin does not document a
signed delivery timestamp. Duplicate suppression on form and submission
ID lasts 24 hours; Basin can retry for up to 28 hours or re-fire manually,
so older redeliveries can repeat. There is no backfill. Routing discovers
forms on the first ten API pages. The [public API](https://usebasin.com/api_docs/v1/swagger.yaml)
does not document returning or setting the signing secret; collect it
from the webhook's Basin edit page.

## Official references

- [API reference](https://docs.usebasin.com/developer-features/api-reference/)
- [OpenAPI specification](https://usebasin.com/api_docs/v1/swagger.yaml)
- [Authentication](https://docs.usebasin.com/developer-features/authentication/)
- [API access and plans](https://docs.usebasin.com/account-management/api-access/)
- [Webhook re-firing](https://docs.usebasin.com/integrations/webhooks/)
