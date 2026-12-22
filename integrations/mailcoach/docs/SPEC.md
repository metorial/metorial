# Mailcoach Integration Specification

## Overview

Mailcoach is an email marketing platform built by Spatie that allows sending email campaigns, managing subscriber lists, setting up email automations, and sending transactional emails. It talks to an external outgoing mail provider to send out email campaigns reliably while keeping costs low. This integration connects to hosted Mailcoach accounts through their mailcoach.app subdomain.

## Authentication

Authentication to the Mailcoach API is done by using a Bearer token. You can create a new token in your account.

The token is passed via the `Authorization` header as `Bearer <token>`. All requests must also include `Accept: application/json` and `Content-Type: application/json` headers.

All endpoints start with `https://[[your-domain]].mailcoach.app/api`. This means authentication requires two pieces of information:

- **API Token**: Generated from the API Tokens screen in Mailcoach settings.
- **Domain**: Your Mailcoach subdomain (the `your-domain` portion of `your-domain.mailcoach.app`).

Example request:

```
curl https://<your-domain>.mailcoach.app/api/user \
  -H "Authorization: Bearer YOUR_API_TOKEN" \
  -H 'Accept: application/json' \
  -H 'Content-Type: application/json'
```

There are no OAuth flows or scopes — it is a simple API token-based authentication scheme. Use get_current_user to inspect the account that owns the token.

## Events

Create a webhook in the hosted team’s **Settings → Webhooks**, enter the public HTTPS URL, then save the endpoint secret and the connected Mailcoach subdomain to finish setup. Use an **All API endpoints** token with access to the team's email lists and the corresponding subscriber, campaign, or send resources. A send-only token cannot receive these events. Select `SubscribedEvent`, `ResubscribedEvent`, `UnconfirmedSubscriberCreatedEvent`, `UnsubscribedEvent`, `CampaignSentEvent`, `ContentOpenedEvent`, or `LinkClickedEvent`. An unconfirmed subscriber is not a confirmed recipient. Campaign sent is not an inbox-delivery receipt, and automated traffic can generate opens and clicks.

An example subscription event contains `subscriberId: "2051c60c-a9f3-31d0-a58c-7adcc32ea2e3"`, `emailListId: "a69075c6-ff5c-4b6a-b217-12026cb72e4f"`, `email: "reader@example.com"`, `firstName: "Alex"`, `lastName: null`, and `occurredAt: "2026-11-18T10:00:00.000000Z"`. Subscriber and campaign events use the resource ID, event type and event timestamp as the event ID. Opens and clicks use the provider's open or click UUID. Tag changes and bounces are not exposed because they lack a documented timestamp specific to each occurrence.

The signed body does not identify the Mailcoach team. Before returning an event, the receiver verifies its exact subscriber, campaign, or send through the connected team’s API. Missing, deleted, detached, or inaccessible resources can prevent verification. Mailcoach gives each delivery up to 10 seconds and retries failures after 10, 100, 1,000, and 10,000 seconds (plus queue delays). The receiver rejects events more than 24 hours old. Hosted Mailcoach disables an endpoint after five consecutive deliveries exhaust their retries; fix the issue in Webhook logs and re-enable the endpoint. Re-enabling does not guarantee replay.

See the [Mailcoach webhook guide](https://www.mailcoach.app/docs/advanced/webhooks/).

## Features

### Email List Management

Create, update, delete, and retrieve email lists (mailing lists). Each list requires a name and a default from email address. Lists can be configured with custom confirmation emails and various subscription settings.

### Subscriber Management

Manage subscribers within email lists — list, add, update, delete, confirm, unsubscribe, and resend confirmation for subscribers. Subscribers can be filtered by email, name, tags, and subscription status (unconfirmed, subscribed, unsubscribed). Tags can be added to or removed from individual subscribers. Subscribers support custom extra attributes/fields.

### Subscriber Imports

Bulk import subscribers into email lists. This allows uploading subscriber data rather than adding them one by one via the API. Imports default to preserving existing unsubscribed addresses, addresses absent from the CSV, and existing tags. Call get_subscriber_import with the returned UUID to monitor asynchronous completion.

### Campaign Management

Create, update, delete, schedule, send, and retrieve campaigns. Campaigns can be built with raw HTML or Markdown (when using a template). Campaigns can be filtered by status: draft, scheduled, or sent. Schedule timestamps use YYYY-MM-DD HH:mm:ss, as required by the API. You can send test emails for a campaign before sending it to the full list. After sending, you can retrieve campaign analytics including opens, clicks, unsubscribes, and bounces.

### Templates

Manage reusable email templates that can be used when creating campaigns. Templates allow you to define a base HTML structure with placeholder fields that get filled in when creating a campaign.

### Transactional Emails

Send transactional emails via the API. You can reference a pre-built transactional email template by name, or provide custom HTML. Call list_transactional_templates to discover names for send_transactional_email. Transactional emails support parameters like subject, from, to, cc, bcc, replacements (for placeholder values), and can optionally be stored in the log or faked for testing.

### Tags and Segments

Create, update, and delete tags on email lists. Tags can be marked as visible or hidden in subscriber preferences. Segments can be created based on combinations of positive and negative tags, allowing targeted sending to subsets of a list.

### Sends

View and manage individual sent items. Sends can be filtered by subscriber, campaign, automation mail, or transactional mail log item.

### Suppressions

Manage suppressed email addresses to prevent sending to specific addresses.

### Links

Retrieve tracked links from campaigns to view click statistics.

## API References

- [Authentication and current user](https://www.mailcoach.app/api-documentation/introduction/authentication/)
- [Subscribers](https://www.mailcoach.app/api-documentation/endpoints/subscribers/)
- [Subscriber imports](https://www.mailcoach.app/api-documentation/endpoints/subscriber-imports/)
- [Transactional emails and templates](https://www.mailcoach.app/api-documentation/endpoints/transactional-mails/)
- [Campaigns](https://www.mailcoach.app/api-documentation/endpoints/campaigns/)
