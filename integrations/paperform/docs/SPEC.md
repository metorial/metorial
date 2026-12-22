# Paperform API Specification

## Overview

Paperform is an online form builder that supports surveys, quizzes, payment forms, scheduling forms, and order forms with conditional logic. It also includes Papersign, an integrated document signing product for collecting eSignatures. The platform provides a REST API for managing forms, submissions, products, coupons, and Papersign documents programmatically.

## Authentication

Paperform uses API Key authentication. You can generate an API key from your account page at https://paperform.co/account/developer. The API key must be sent with every request in the `Authorization` header using the Bearer scheme:

```
Authorization: Bearer <your_api_key>
```

The base URL for all API requests is `https://api.paperform.co/v1`.

The API is available on specific pricing plans. There are two tiers: Standard API (available on Pro, Business, and Enterprise plans) and Business API (available only on Business and Enterprise plans), which provides access to additional features like webhook management via the API.

## Features

### Form Management

Retrieve a list of all forms, get details for a specific form by slug or ID, and update form settings. Forms are identified by either their slug or unique ID.

### Form Fields

List and retrieve individual form fields for a given form. Fields can also be updated, allowing you to modify question configuration programmatically. Each field is identified by a unique field key.

### Submissions

Retrieve and manage form submissions. You can list all submissions for a form, get individual submission details, and delete submissions. Submissions can be accessed either through a form (by form slug/ID) or directly by submission ID.

### Partial Submissions

Paperform provides access to partial submissions — form responses that were started but not completed. You can list, retrieve, and delete partial submissions. Partial submission data is available for 30 days after each drop-off.

### Products

Manage products associated with payment/order forms. You can list, create, retrieve, update, and delete products on a form. Products are identified by SKU. You can also update a product's available quantity and sold count independently.

### Coupons

Create and manage discount coupons for forms. Supports listing, creating, retrieving, updating, and deleting coupons. Each coupon is identified by its code.

### Spaces

Spaces allow organizing forms into groups. You can list, create, retrieve, and update spaces, as well as list all forms within a specific space.

### Translations

Manage form translations for multilingual support. You can list, create, retrieve, update, and delete translations.

### Papersign Documents

Manage eSignature documents through the Papersign API. You can list and retrieve documents, send documents for signing, copy documents, cancel in-progress documents, and move documents between folders.

### Papersign Folders

List existing Papersign folders and create new ones for organizing documents.

### Papersign Spaces

List Papersign spaces to view how documents are organized at the top level.

## Events

Enable `form_submissions` using a Standard API key and identify the form ID
(not its slug) from `list_forms`. Finish setup and then add a dedicated
[New Submission webhook](https://paperform.com/help/articles/how-to-use-webhooks/)
in that form's editor with the exact URL and private `X-Paperform-Webhook-Secret`
header shown during setup. Remove that webhook in Paperform when you stop
using it.

`submission_created` emits `submission.created` only after a
[form-scoped submission lookup](https://paperform.readme.io/reference/getformsubmission)
with the connection's API key confirms the submission and form IDs. Answers
come from the authenticated lookup, not the incoming body. For example:

```json
{"formId":"myFormId","submissionId":"5d40fdaf174b4c0007043072","createdAt":"2026-01-15T12:05:00Z","answers":{"tgp8":"Test 123"}}
```

Paperform does not sign the body or provide a delivery timestamp. The private
header authenticates the request and identifies the configured form; the
authenticated API lookup confirms the actual form. Routing discovers forms
on the first ten API pages of up to 100. Duplicate suppression on form and
submission ID lasts 24 hours. Paperform retries some connection failures
but does not retry HTTP errors and can disable a repeatedly failing webhook.
There is no backfill. The [Business create
API](https://paperform.readme.io/reference/createformwebhook) does not
document custom headers, so setup uses the form editor.
Partial submissions are not emitted: the trigger is for completed forms.
Papersign events are not emitted: the [Papersign webhook
API](https://paperform.readme.io/reference/postpapersignfolderwebhooks) does
not document a verification secret, and the [document
list](https://paperform.readme.io/reference/listpapersigndocuments) is
ordered by creation, not by changes to signing state.

### Provider-side Webhooks

Paperform supports webhooks for both form submissions and Papersign document events. Webhooks can be managed via the API (Business API tier required) or configured through the form editor UI.

### Form Submission Events

Webhooks can be triggered in response to a New Submission or a Partial Submission. Webhooks POST a JSON payload on submission to the saved webhook URL(s). The payload includes all question data, submission ID, creation timestamp, IP address, and payment information if applicable. Paperform webhooks support custom headers, which can be used for authentication and supplying additional information. Partial Submission webhooks are only triggered when a given partial response has not been updated within the last 30 minutes, and has not been submitted yet.

### Papersign Document Events

Webhooks can be configured to fire when signature requests are sent out, when a document's signatures are completed, or at any other point during the signing process. Each webhook is associated with a specific space or folder, rather than a single document. Available trigger events are:

- **Document sent** — A signature request has been sent out.
- **Document completed** — All parties have signed. This is the only event that includes a URL for the signed document in the payload.
- **Document cancelled** — The document owner cancelled the signature request.
- **Document rejected** — A signer rejected the document.
- **Document expired** — The document reached its expiry time before all parties signed.
- **Signer notified** — A signer was notified about the document.
- **Signer viewed** — A signer viewed the document.
- **Signer consent accepted** — A signer accepted the electronic consent disclosure.
- **Signer nominated** — A different signer was nominated.
- **Signer signed** — An individual signer completed their signature.

You can configure whether the webhook fires for documents in sub-folders ("all descendants") or only direct children of the current space or folder. Multiple trigger events can be selected for a single webhook.
