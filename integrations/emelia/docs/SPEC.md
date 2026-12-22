# Emelia API integration specification

## Overview

Emelia is a B2B prospecting platform that provides cold email outreach, LinkedIn automation, email finding/verification, phone number finding, LinkedIn Sales Navigator scraping, and email warmup. It supports multi-channel campaigns combining email and LinkedIn, with built-in deliverability tools and a unified inbox for managing replies.

## Authentication

Emelia uses API key authentication. The API key must be passed in the `Authorization` header of each request.

- **Type:** API Key
- **Header:** `Authorization`
- **Obtaining the key:** The API key can be found in your Emelia account settings at `https://v3.emelia.io/settings/api`.

Example header:

```
Authorization: your-api-key-here
```

No OAuth flow or additional scopes are required. All API features are accessible with a single API key tied to the authenticated user's account.

## Features

### Email Campaigns

Create and manage cold email campaigns, including adding/removing contacts, managing contact lists, configuring campaign steps (email sequences), starting and pausing campaigns, and sending test emails. You can update campaign settings such as global configuration, provider settings, campaign name, and multi-step sequences. Campaign activity logs and statistics (opens, clicks, replies) can be retrieved. Contacts can be blacklisted at the account level. Custom fields can be set on individual contacts. Replies can be sent directly through the API via Emelia's merged inbox.

### LinkedIn Campaigns

Create and manage LinkedIn outreach campaigns, including adding/removing contacts, managing LinkedIn contact lists, configuring campaign steps, and updating campaign settings. Campaign activities and statistics can be retrieved. Custom fields can be set on LinkedIn contacts.

### Advanced Campaigns

Advanced campaigns support multi-channel workflows combining email and LinkedIn in a single campaign. They offer the same contact and list management features, plus manual task management — you can retrieve pending manual tasks for a campaign and update their status. Campaign activities and statistics are available.

### Email Finding and Verification

Find the professional email address of a single contact by submitting a job, then retrieve the result. Email finding submits fullname, companyName, country and optional companyWebsite. Phone finding submits the prospect's LinkedIn profile URL. These tools also accept an existing job ID without resubmitting prospect details. Email verification is also available as a separate tool to validate existing email addresses. These operations are asynchronous (job-based); you submit a request and poll for the result. Uses credit-based billing — credits are only consumed when an email is found.

### Phone Number Finding

Find the phone number of a single contact from a LinkedIn profile URL by submitting a job and retrieving the result asynchronously. This also uses the credit-based system.

### Email Provider Management

List, add, and manage email sending providers (mailboxes) connected to your Emelia account. You can enable or disable email warmup for each provider to build and maintain sender reputation.

### LinkedIn Scraping

Create and manage LinkedIn Sales Navigator scrapers to extract contact data at scale. Scrapers can be created, paused, resumed, renamed, split, and deleted. You can start enrichment on scraped data (to find emails/phones) and download the resulting data. LinkedIn authentication configurations can be managed separately (list and create credentials).

## Events

Enable `campaign_email_replied` or `campaign_linkedin_replied` on an API-key connection and select one non-archived multichannel campaign. The [campaign picker](https://docs.emelia.io/docs/campaigns/list-campaigns) searches and displays 50 choices at a time. Polling reads [`MAIL_REPLIED` and `LINKEDIN_REPLIED` activities](https://docs.emelia.io/docs/replies/list-campaign-activities) for the selected campaign every 15 minutes. `campaign.email_replied` and `campaign.linkedin_replied` use the campaign ID and activity ID together for deduplication. Example output: `{"id":"6650f1a2b839d80011c5e001","campaignId":"6650f1a2b839d80011c5a0f1","contactId":"6650f1a2b839d80011c5d001","channel":"email","repliedAt":"2026-10-08T09:12:00.000Z","reply":{"text":"Sounds good, call me Tuesday."}}`.

The first check only records a starting point and reports no replies. The saved checkpoint uses a 45-minute overlap and a 10-minute delay for cached results, so the second check can include replies from the 10 minutes before the first. Each poll makes at most 15 activity requests (30 rows per page); an incomplete window does not advance the checkpoint. This leaves headroom under the [Start plan's 100 requests per minute](https://docs.emelia.io/docs/rate-limits), but simultaneous callbacks and tools share the account quota. Offset paging and archives can hide activity, and replies arriving outside the overlap may be missed. Subsequent replies are not stored in the campaign activity feed. The trigger does not use or change [unsigned campaign webhooks](https://docs.emelia.io/docs/webhooks/campaign-activity).

Emelia supports webhooks for monitoring campaign activity and scraper completion.

### Campaign Activity Webhooks

Webhooks can be created to watch activity for a specific campaign. Supported events include email opens, email clicks, and email replies. Webhooks are configured per campaign with a target URL. You can list, create, delete, and test webhooks via the API.

### LinkedIn Scraper Webhooks

Webhooks can be added to a LinkedIn scraper, with "FINISHED" and "ERROR" events available. The webhook is called via POST with the scraper name, ID, event type, and error details if applicable. Webhooks can be added to or removed from individual scrapers.

## Current multichannel workflows

`manage_advanced_campaign` supports reading and changing campaign state in addition to creation, listing, and manual tasks. Use `update_advanced_campaign` to configure a sequence tree, sender identities, settings, and recipient lists. Settings are merged with the current schedule before submission. Use `manage_lists` to discover list IDs, manage list lifecycle, and retrieve paginated contacts.

Campaign contact listing accepts zero-based `page` and `perPage`, and returns the matching count. Contact removals and custom-field updates require campaign context; legacy email and LinkedIn contact IDs are resolved to the native email/profile selector without changing their meaning.

Scraper downloads accept format 1 (with emails), 2 (without emails), or 3 (all contacts, default), and return a downloadable CSV. Enrichment requires a country code. Scraper splitting detaches already collected contacts; the provider decides the split.

## Official API reference

- [API routes](https://docs.emelia.io/docs/all-endpoints)
- [Authentication](https://docs.emelia.io/docs/authentication)
- [OpenAPI specification](https://docs.emelia.io/openapi/emelia.json)
