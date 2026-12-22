# Formcarry Integration Specification

## Overview

Formcarry is a form backend (or form endpoint) that allows you to collect form submissions from your HTML or Javascript form with as minimum configuration as possible. It provides features like email notifications, file uploads, spam protection, and integrations with other apps.

## Authentication

Formcarry uses **API Key** authentication.

Every team has an API key that can be found under the Integrations section of the dashboard. Copy this key first, as you will use it for authorization in all requests.

Pass your `api_key` in the request header for every request made to the API.

- **Header name:** `api_key`
- **Header value:** Your team's API key
- **Auth verification endpoint:** `https://formcarry.com/api/auth`

Example:

```
curl -H "api_key: YOUR_API_KEY" https://formcarry.com/api/auth
```

A successful authentication response returns:

```json
{
  "status": "success",
  "message": "You are successfully authenticated, please pass your api_key in every requests header."
}
```

## Features

### Form Management

Create and delete forms via the legacy management API. Creation accepts notification emails, redirects, reCAPTCHA settings, a webhook URL, retention settings, and thank-you page options. The returned endpoint URL includes the form ID for later operations. Listing in the current API is used for event setup, not exposed as a tool.

### Submission Collection

The `submit_form` tool posts named text fields as JSON to `https://formcarry.com/s/{formId}` and requests a JSON response. It uses the public form endpoint without sending the team API key. Form validation, spam protection, and configured notifications apply. This tool does not upload files.

### Submission Retrieval

Retrieve form submissions programmatically with support for filtering, sorting, and pagination. Available filters include:

- **Date range:** Filter by number of days (e.g., last 7 days).
- **Attachments:** Filter submissions with or without file attachments.
- **Spam status:** Filter spam vs. non-spam submissions.
- **Custom field filters:** Filter by specific field values using contains/not-contains operators.

Submissions can be sorted by any field in ascending or descending order.

### Email Notifications and Auto-Responses

Formcarry provides a unique URL that allows you to receive emails from your form, send auto-responses, upload files, and trigger Zapier zaps. You can configure custom email templates and use custom SMTP email servers for sending notifications.

### Spam Protection

Formcarry has advanced in-built systems to block spam submissions. It also supports Google ReCaptcha integration for additional protection. You can whitelist specific domains that are allowed to submit data to your form endpoint.

### Stripe Payments

Formcarry supports collecting payments through Stripe integration directly from form submissions.

### Field Validations

You can define validation rules for form fields to ensure data quality before submissions are accepted.

### Team Collaboration

Formcarry supports inviting clients or team members to your form, then using formcarry together. You can join multiple teams with your account and have control over different projects.

### Data Export

You can download all the submissions in CSV format directly from the dashboard, facilitating analysis in Excel, sharing with stakeholders, or importing into CRMs. JSON export is also supported.

### Third-Party Integrations

Formcarry integrates form submissions with more than 1500+ apps such as Google Sheets, Notion, or Slack. Zapier integration is natively supported for connecting to additional services.

## Submission events

Enable `submission_created` (`submission.created`) and select a form from
the list of forms available to your trigger key. Keep your legacy key for
tools and add a separate current Formcarry API key in the connection's
optional trigger-key field. The key is verified at `GET /v1/me` and must have
`forms:read` and `submissions:read` on the same team. Form selection and polling
use only that key; connections that use just the legacy key can still run tools.

Events are checked every 15 minutes. Only submissions created after the
first successful check are eligible. The poller reads up to five pages per
check and resumes an unfinished window on its next check; this requires a
deployment with durable polling checkpoints. On HTTP 400 `invalid_cursor`,
the poller restarts the same unfinished window and retains the IDs already
emitted in that window. Other errors leave progress unchanged. Deleted records
and records not visible when their time window closes cannot be recovered.
No provider webhook is created: the
[webhook creation reference](https://formcarry.com/docs/api-reference/forms/add-a-webhook)
documents signing and the event name but does not publish a stable delivery
identifier or body schema.

An event includes `formId: "AbC123xyz"`,
`submissionId: "64c000000000000000000001"`,
`submittedAt: "2026-01-15T10:00:00.000Z"`, `isSpam: false`, and the `submission`
record with its original fields and metadata. The event ID combines the form
and submission IDs; duplicate events with the same ID are suppressed for
24 hours. Live polling was not verified.

- [Current API key verification and scopes](https://formcarry.com/docs/api/authentication)
- [Legacy API key](https://formcarry.com/docs/api/legacy/authentication)
- [API error codes](https://formcarry.com/docs/api/overview#errors)
- [Submission filters and cursor pagination](https://formcarry.com/docs/api-reference/submissions/list-submissions)
