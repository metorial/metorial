# SendFox API Specification

## Overview

SendFox is an email marketing platform designed for content creators. Its REST API lets you manage contacts, campaigns, lists, automations, and forms programmatically. Free accounts have limited API access, including account identity and transactional email; OAuth client creation requires a paid plan.

## Authentication

SendFox supports two authentication methods, both based on OAuth 2.0:

### Personal Access Token

For simple or server-side integrations. Create a personal access token at https://sendfox.com/account/oauth. Once the token is generated it will only be shown once, so be sure to take note of it before closing the window. Include the token as a Bearer token in the `Authorization` header:

```
Authorization: Bearer {TOKEN}
```

### OAuth 2.0 (Authorization Code)

For custom integrations that require users to authenticate in order to get access tokens to make API requests on their behalf, you'll need to create an OAuth 2.0 client. Create OAuth 2.0 clients from the settings page at https://sendfox.com/account/oauth. The flow uses the `authorization_code` grant type.

- **Authorization URL:** `https://sendfox.com/oauth/authorize`
- **Access Token URL:** `https://sendfox.com/oauth/token`
- **Base API URL:** `https://api.sendfox.com`

Credentials required: Client ID and Client Secret (obtained when creating the OAuth app). No specific scopes are documented; a single token grants access to all API features available to the authenticated user.

## Transactional email events

Configure the receiver in **Transactional → Webhooks**, choose the native SendFox format, and select `sent`, `delivered`, `delayed`, `bounced`, `complained`, or `failed`. SendFox supports one public HTTPS URL with no redirects. Copy its `whsec_` signing secret and enter the numeric account ID from Get Account (`userId`) or `GET /me` (`id`). Finish setup before testing. These are transactional events, including sandbox traffic, not newsletter campaign events.

The connection needs both account identity and transactional read access. Prefer a current personal access token. Before returning an event, the receiver looks up its exact message and checks the recipient and timeline under that connection. A missing message or timeline entry cannot be verified; SendFox retains these logs for 30 days. The timeline does not identify a recipient on each row, so per-recipient attribution comes from the signed delivery after confirming that address is on the message.

An event returns, for example, `deliveryId: "whd_5f0c2a9e1b7d4c3a8e6f1d2b"`, `messageId: "tm_4f0c9b2e7d1a5c3e8b6f2a9d"`, `recipient: "ada@example.com"`, the current `messageStatus` (which can advance beyond the event's type), `subject`, `tag`, `occurredAt`, and optional server status, reason, and message `mode` (`test` or `live`) values (null when absent). IDs are per recipient delivery; retries reuse the same delivery ID. SendFox times out after 10 seconds and retries failures after 1 minute, 15 minutes, 2 hours and 18 hours. The receiver accepts signatures within five minutes of their signed timestamp.

See the [SendFox webhook contract](https://sendfox.com/developer/transactional.md#webhooks), [message lookup](https://sendfox.com/developer/transactional.md#look-up-an-email), and [setup guide](https://help.sendfox.com/article/1100-send-transactional-email-from-your-app#webhooks).

## Contact-created events

Connect an account with access to `GET /contacts` and enable **Contact Created**. No webhook setup is needed. The first run checks `GET /contacts?count_only=true` to confirm contact-list access, then establishes the starting time without importing earlier history. Free accounts without contact-list access do not activate the observer. Later runs use the [documented contact creation filters](https://sendfox.com/developer/docs/#tag/Contacts) every 15 minutes, with a two-minute settling delay. The observer persists the completed UTC time boundary and resumes it after interruptions. It does not report edits or contacts removed before they could be read.

An event can include `accountId: 12345`, `contactId: 6789`, `email: "ada@example.com"`, `firstName: "Ada"`, `lastName: null`, and `createdAt: "2026-10-10T12:00:20Z"`. The event ID uses the account and contact IDs. Large windows are split into smaller time ranges. SendFox does not document stable ordering within a second; when more than 1,000 records share one second, polling stops at the last complete boundary and reports the affected UTC second. If a later API response can return the complete partition, retrying resumes there. Otherwise reconcile the affected second and subsequent unprocessed contacts from SendFox (contact support if needed) before recreating the callback. Recreating it starts from the current time and does not backfill the gap. Sustained high volume can delay catch-up.

## Features

### Contact Management

Create, update, delete, and list contacts (subscribers). Contacts can be searched and filtered by email or subscription status. You can view a contact's email activity including open, click, bounce, and unsubscribe history. Batch import allows creating or updating up to 1,000 contacts in a single request. Contacts can be unsubscribed by email address.

- Contacts can be assigned to one or more lists upon creation or update.
- Custom contact fields (text, number, date) can be defined and set per contact.

### List Management

Create, update, delete, and list contact lists. You can view contacts within a specific list, add contacts to a list, and remove contacts from a list. Lists include aggregate engagement metrics (average open and click rates).

- A list cannot be deleted if it is in use by forms, landing pages, or automations.

### Campaign Management

Create, update, delete, and list email campaigns. Campaigns are created as drafts and can be sent immediately or scheduled for a specific time. You can retrieve campaign performance statistics including sent count, open/click/bounce/unsubscribe/spam counts and rates.

- Campaigns require HTML content, a subject line, sender name, and sender email.
- Only draft campaigns (not yet sent) can be updated or deleted.
- Subject lines cannot start with "RE:" or "FWD:".
- At least one list must be assigned to send or schedule a campaign.

### Automation Management

Create, update, delete, and list email automations. Automations consist of a trigger and a sequence of timed emails. You can add, update, reorder, and remove individual emails within an automation.

- Supported trigger types: contact added to a list (`apply_list`), campaign opened (`open_campaign`), or campaign link clicked (`click_campaign`).
- Each automation email has a configurable delay (in hours, 0–5000) before sending.
- Automations can be activated or deactivated.

### Form Management

Create, update, delete, and list subscription forms. Forms are linked to one or more lists that contacts are added to upon submission.

- Optional redirect URL after submission.
- Optional GDPR consent checkbox requirement.
- Free users are limited to one form.

### Sender Domain Management

Add, validate, and delete custom sender domains for email whitelabeling. You can retrieve required DNS records and trigger DNS validation for a domain.

- Requires an active subscription.

### Custom Contact Fields

Define custom fields (text, number, or date types) to store additional data on contacts. Fields can be created, updated (label only), and deleted. Field type is immutable after creation.

### User Information

Retrieve the authenticated user's profile including current contact count and contact limit.
