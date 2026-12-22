# Stannp API integration

Stannp automates direct mail through recipients, mailing groups, individual letters and postcards, and bulk campaigns.

## Authentication

Connect with an API key and select the account region. US requests use `https://api-us1.stannp.com/v1/`; UK/EU requests use `https://api-eu1.stannp.com/v1/`. Connection profile requests send the API key in the documented `Key` header. Existing tools keep their HTTP Basic authentication behavior, with the key as the username and an empty password. Requests use HTTPS and POST bodies use form encoding. Existing connections retain their saved region until reconnected.

[Authentication and responses](https://www.stannp.com/us/direct-mail-api/guide), [UK/EU guide](https://www.stannp.com/uk/direct-mail-api/guide).

## Mail and recipients

`send_postcard` accepts an existing recipient or inline address and a template or front artwork. `send_letter` accepts an existing recipient or inline address and either a template or a PDF/DOC file, up to 25 pages. Test mode creates a sample without dispatch or charges. Generated PDFs are downloadable; existing PDF URL metadata remains available.

Recipient and group tools support paginated discovery, creation, removal, and group membership changes. Address validation requires an address line and a city or postal code; validation is available for US and UK addresses.

[Postcards](https://www.stannp.com/us/direct-mail-api/postcards), [letters](https://www.stannp.com/us/direct-mail-api/letters), [recipients](https://www.stannp.com/us/direct-mail-api/recipients), [groups](https://www.stannp.com/us/direct-mail-api/groups), [addresses](https://www.stannp.com/us/direct-mail-api/addresses).

## Campaign workflow

Create a campaign with a recipient group and artwork or a template. Prefer the documented `a6-postcard`, `a5-postcard`, or `letter` campaign types. The existing `postcard` option maps to `a5-postcard` for A5 size and otherwise to `a6-postcard`. Other existing type choices remain available for compatibility.

Call `get_campaign_sample` to review a PDF before approving the campaign. Sample links last 30 minutes and are renewed before expiry. Approve the campaign to lock its design and selected recipients, check its cost, then use `list_booking_dates` and `book_campaign` to schedule dispatch. Deletion is restricted by the provider to unbooked campaigns.

[Campaign API](https://www.stannp.com/us/direct-mail-api/campaigns).

## Reporting and balance

Reporting tools expose status totals and individual mailpieces over an inclusive date range. When filtering by a tag, supply a status because the tag follows the status in the API path. Account tools expose available balance and existing identity metadata.

[Reporting](https://www.stannp.com/us/direct-mail-api/reporting), [account balance](https://www.stannp.com/us/direct-mail-api/account).

## Events

The Stannp Mailing Events group (`mailing_events`) handles `campaign.status_changed` and `mailpiece.status_changed`. Use an API key from the same regional account as the webhook. In the connection’s optional Webhook Signing Secret field, enter a unique random secret of at least 24 characters. Use the same secret in the receiver setup and in Stannp. Do not reuse the secret across hooks or accounts: signed Stannp events carry a hook ID but no account or region, so the secret is what links the hook to the connection. Connections without a secret can still use tools but do not receive these events.

Finish receiver setup before creating or testing the webhook in Stannp Settings. Enter the webhook ID if you already know it; if supplied, deliveries must match it. Then paste the supplied HTTPS URL in Stannp, enter the same secret and enable Campaign Status and/or Mailpiece Status. Stannp requires HTTP 200 on its initial URL test, which produces no event.

Stannp makes [webhooks](https://www.stannp.com/us/direct-mail-api/webhooks) available on [Growth, Premium and Enterprise](https://www.stannp.com/llms/developers.md), with 2, 4 and unlimited hooks respectively. It sends up to 50 records per delivery, retries three times at 30-second intervals and pauses a hook after five failures in 24 hours. Resume or remove the hook in Stannp Settings.

Each record emits an event such as `{ "event": "mailpiece_status", "webhookId": "1234", "resourceId": "21", "status": "delivered", "resourceType": "letter", "occurredAt": "2024-01-15 10:30:00" }`. The hook, family, resource, status and original notification time identify retries; duplicate keys are retained for 24 hours. Stannp does not document a timezone or signed request time for replay expiry. Recipient events are not included.
