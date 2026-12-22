# CentralStationCRM API Specification

## Overview

CentralStationCRM is a cloud-based customer relationship management platform built for small teams and SMEs. It is a web-based CRM solution offering features for contact and communications management, centralizing the storage of contacts, notes, emails, and tasks in one place, and includes a deals section for managing sales prospects. As a German company, CentralStationCRM stores all customer data in Germany under German data protection regulations.

## Authentication

The CentralStationCRM API uses API keys to authenticate requests. You can view and manage your API keys in the account settings.

Every CentralStationCRM user can create an API key in "My settings". The API key must then be passed via the header `X-apikey` for each call. Passing the API key as a URL parameter is deprecated.

All API requests must be made over HTTPS. API requests without authentication will fail.

The API base URL is tenant-specific, following the pattern:

```
https://{accountname}.centralstationcrm.net/api/
```

Where `{accountname}` is the unique subdomain for your CentralStationCRM account (e.g., `mycompany.centralstationcrm.net`).

**Required credentials:**

- **API Key**: Generated per user in "My Settings" → "Manage external applications (API)"
- **Account Name**: Your CentralStationCRM subdomain/account name

## Features

### Contact Management (People & Companies)

A contact page contains all contact details, notes, emails, documents, and upcoming tasks. The API allows creating, reading, updating, and deleting both people and company records. You can add addresses, assistants, avatars, and contact details to people, making every customer profile richer. People and companies can be linked to each other.

### Deal Management

The deal section gives you an overview of expected income and is a way to keep track of how sales are doing. You may use tags to categorize and filter deals by product type or customer group. Deals include properties such as due date, volume, and probability. Deals can be associated with people and companies.

### Project Management

Once you win a deal, you can turn it into a project and start with tasks and to-do lists. Projects serve as a way to organize post-sale work and ongoing engagements.

### Task Management

You can keep an eye on upcoming tasks and collaborate with coworkers. Tasks can be assigned to users and linked to contacts, deals, or projects.

### Notes & Communication History

Notes, tasks, telephone calls, emails, and more can be stored so that employees always have all the important information available. The API allows creating and retrieving notes associated with contacts, deals, and projects.

### Tagging & Filtering

You can tag contacts or leads with keywords which makes it easy to filter for certain criteria like the industry, area, or channel. Tags are available on people, companies, and deals.

### Email Logging

You can retrieve the current API user's maildrop for people and companies, which is used for forwarding emails into CRM records. The API provides access to email records stored against contacts.

### Milestones & Life Events

You can record important life events or milestones (like birthdays or anniversaries) for each person to support personalized outreach.

### Statistics

The API offers a stats function that provides counts and sums for various objects (e.g., number of deals, sum of deal values).

## Events

Enable `person_created` or `person_updated` in the `people` group using the
account subdomain and a key that can list people. No provider webhook setup is
necessary. The provider documents [hook management](https://help.centralstationcrm.com/en/article/481/monitor-events-by-using-webhooks)
but not delivery authentication. Events use the [People API’s date filters and
pagination](https://api.centralstationcrm.net/api-docs/v1/swagger.json) instead.

The source checks at 15-minute intervals and observes records from activation,
without replaying historical data. It requires saved checkpoints. It reports
record snapshots, not deletions or every intermediate edit. Full first pages
are divided into disjoint person-ID ranges so edits cannot shift other records
past a page offset. Each run uses at most twelve API requests of up to 250
records each and resumes an unfinished window in the next run. Failed reads do
not advance the checkpoint. A person ID, change type, and timestamp identify
each event. Sample output: `{"personId":42,"firstName":"Emil",
"lastName":"Sommer","occurredAt":"2026-03-01T10:05:00Z"}`.
