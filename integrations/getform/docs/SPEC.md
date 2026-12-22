# Getform Integration Specification

Getform is now Forminit, a headless form backend. This integration exposes the documented submission and retrieval APIs.

## Authentication

The default `apiVersion: v2` connects to `https://api.forminit.com/v1` with the API key in `X-API-Key`. Create a key in Account → API Tokens in the Forminit dashboard. Protected submissions also require this key.

`apiVersion: v1` preserves the legacy `https://api.getform.io/v1` retrieval endpoint with its form-specific `token` query parameter. Legacy tokens are not sent as Forminit API keys. Current legacy documentation was unavailable during this refresh, so legacy provider behavior remains unverified.

## Tools

- `submit_form`: POST structured JSON blocks to `https://forminit.com/f/{formId}`. Sender and tracking blocks use properties; field blocks use names and values. Use the optional `values` array for multi-choice select or checkbox blocks, omitting `value`. Supports up to 100 field blocks, 50 of each field type, and one of each object block. File uploads require multipart requests and are not exposed.
- `get_submissions`: GET `/forms/{formId}` with page, size, query, files, and timezone options. Returns pagination, field data, workflow state, and optional file metadata. The authoritative `id` is a string; `submissionId` is present only for numeric legacy IDs. `active` preserves the API's boolean active flag and `status` remains a string.

Failures and malformed responses are reported as service errors. No undocumented account, form-management, or identity endpoints are exposed.

## Form submission events

The `form_submitted` trigger (`form.submitted`) uses a manually configured
Forminit **Send webhook** workflow step. Add the step beneath **Submission
received** or the branch you want to monitor. Enter the step's signing secret
in the default v2 connection and in the callback setup. Complete callback
setup before testing the endpoint, then select **Publish**. Free plans have
one webhook step per form; Pro and higher can add more. Each connection is
paired to one step secret. Legacy Getform token connections do not receive
these events.

An event can return `submissionId: "xK9mLpQr2vNtYw8z"`,
`formName: "contact-form"`, `submissionStatus: "Open"` and
`data: {"sender":{"firstName":"James"}}`. Nested fields, file links, and
optional `ai` metadata are preserved when supplied. The event ID is the
provider's webhook delivery ID; retries with the same ID are deduplicated for
24 hours. Signed requests must be within five minutes of their signed
timestamp. Remove the step and publish the workflow changes to stop sending
events. Rotate the secret in both the connection and the webhook setup
before retesting. No backfill is performed. Forminit does not document the
validation request body; live setup and delivery were not verified.

## Sources

- [Signed webhooks](https://forminit.com/docs/webhooks/)
- [Workflow setup](https://forminit.com/docs/workflow/)
- [Submit Form API](https://forminit.com/docs/submit-form-api/)
- [List Submissions API](https://forminit.com/docs/list-submissions-api/)
- [Form Blocks](https://forminit.com/docs/form-blocks/)
- [API overview](https://forminit.com/docs/)
