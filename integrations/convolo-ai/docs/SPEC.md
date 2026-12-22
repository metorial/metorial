# Convolo AI API Specification

## Overview

Convolo AI (now also known as Brightcall.ai) is an AI-powered communications platform for sales acceleration. It provides features like multi-line dialers, lead routing, and automated follow-up systems. The platform has two core products: Speed To Lead™ for inbound sales and lead generation, and Multi Line Dialer™ for outbound sales.

## Authentication

Convolo AI uses API keys for authentication. Two credentials are required:

- **Widget Key**: Identifies the specific widget (call configuration) being used. Found in the Convolo dashboard under Convolo Leads > Widgets > Settings, on the Main tab.
- **API Key**: Found on the Integrations tab of the widget settings. If the API key field is empty, click the "Generate API KEY" button.

For Speed To Lead™ call creation, the base URL is `https://app.convolo.ai/rest/v1/ext/add_call_api/` (also available at `https://app.brightcall.ai/rest/v1/ext/add_call_api/`), with `widget_key` and `api_key` in the request body or query.

For the **Power Dialer™** API, a separate API key is used as a query parameter (`api-key`) with the base URL `https://api.dialer.brightcall.ai/api/v3/`.

The Speed To Lead™ completion trigger uses the account API key in the `api-key` header at `https://api.leads.convolo.ai/api/v2/`. The existing report tool retains its legacy query-parameter behavior.

## Features

### Trigger Calls to Leads (Speed To Lead™)

Initiate a phone call to a lead and establish the connection with the first available agent. This is the primary API action for the Speed To Lead product.

- **Required parameter**: `lc_number` — the lead's phone number.
- **Optional parameters**: Lead name (`lc_param_name`), email (`lc_param_email`), message, a secondary phone number (`lc_number_2`), country, and custom agent assignments (`lc_param_agent01name`, `lc_param_agent01phone`, etc.).
- Agents can be dynamically defined via the API to override the regular call queue and send calls to specific agents.
- Supports both GET and POST request methods.

### Retrieve Speed To Lead Call Reports

Retrieve a list of past calls and their details from the Speed To Lead product, including call status, duration, agent information, lead information, recording links, and custom parameters.

- Filter by date range, widget IDs, call status (answered, no answer, missed), lead phone number, agent, widget URL, talk time, and answer time.
- Response includes aggregate statistics such as total calls, answered calls, missed calls, and time ranges.

### Retrieve Dialer Call Reports & Statistics

Calls and call statistics data can be retrieved from the Power Dialer product.

- Filter by date range, call types (inbound, outbound, internal), call states (answered, unanswered, failed), agents, teams, projects, tags, outcomes, talk time, and answer time.
- Response includes AI-generated call recording summaries and titles (if enabled).
- The statistics API accepts `dateInterval`, which Brightcall marks required. Public documentation does not specify the accepted values; confirm them with Brightcall support. The input remains optional for compatibility with existing calls.
- A separate statistics endpoint provides aggregated metrics broken down by call direction (all, inbound, outbound, internal) including success/fail counts, talk times, and AI talk time.

### Discover Dialer Agents

`get_dialer_agents` calls `GET /api/v1/agents` with the dialer API key. Supports page size, page, search text, and inclusion of deleted agents. Returns agent IDs, names, extensions, contact details, access levels, deletion status, and pagination.

### Count Dialer Calls

`get_dialer_calls_count` calls `POST /api/v3/stat/calls/count` with the same filters as call reports. Returns the matching total and pagination without retrieving call records.

## Official API References

- [Trigger Speed To Lead calls](https://brightcall.ai/help-center/making-calls-through-an-api-request)
- [Speed To Lead call reports](https://help.brightcall.ai/en/articles/8613115-getting-calls-reports-via-api)
- [Dialer reports, statistics, and pagination counts](https://help.brightcall.ai/en/articles/9867171-getting-dialer-calls-reports-via-api)
- [Dialer agent discovery](https://help.brightcall.ai/en/articles/10009944-get-dialer-agents-by-api)

## Events

| Trigger | Setup | Output |
| --- | --- | --- |
| `speed_to_lead_call_completed` | Add a Brightcall account API key from General settings with Speed To Lead Calls and Leads read (`s2l.calls:read`). Uses `end_call` rows from [call reports](https://help.brightcall.ai/en/articles/8613115-getting-calls-reports-via-api) for the connected widget. | `callId`, `widgetKey`, `status`, `endedAt`, and `durationSeconds` when available. |
| `speed_to_lead_lead_created` | Same account key and report as call completion. Uses `lead_created` rows with a non-null `lead.lead_id` and a creation timestamp, as defined in the [external API reference](https://app.brightcall.ai/brightcall-external-api/). | `leadId`, `widgetKey`, and `createdAt`; no lead contact details. |
| `dialer_call_reported` | Add the optional Power Dialer API key to the connection for [call reports](https://help.brightcall.ai/en/articles/9867171-getting-dialer-calls-reports-via-api). | `callId`, `sessionId`, `timestamp`, `callType`, `state`, and available `durationSeconds` or `projectId`. |

Both groups check reports every 15 minutes. A check reads up to five pages of
500 records, saves the next page, and resumes with the same UTC date range and
event-time cutoff. The time checkpoint advances only after the scan completes.
Speed To Lead uses `widget_ids` if the account key also has `s2l.widgets:read`
and the connected widget is found in one lookup of the first 100 widgets.
Rows are always filtered by the connected widget key.

The first scan looks back one hour; subsequent scans overlap by an hour and
recover up to 48 hours of history. Brightcall describes report exports as
catch-up sources; it does not guarantee a stable snapshot across pages.
Changing rows, late reports, or backlogs past these limits can cause missed
events. A lead already represented as `end_call` will not produce a
lead-created event from that row. Requires a deployment that preserves
polling checkpoints.

Event IDs combine the event type (`speed_to_lead.call_completed`,
`speed_to_lead.lead_created`, or `dialer.call_reported`) with the corresponding
stable call or lead ID. For example:

```json
{
  "callId": "ea5cb446b310dc4a372cc569e6f20f4c",
  "widgetKey": "13fc906a55865f5b86b2d1239573353b",
  "status": "answered",
  "endedAt": "2026-01-20T07:49:55.000Z",
  "durationSeconds": 17
}
```

The [Speed To Lead](https://help.brightcall.ai/en/articles/8617489-getting-call-data-from-api)
and [Power Dialer](https://help.brightcall.ai/en/articles/9859531-brightcall-dialer-api)
webhook guides do not document a signature or equivalent sender verification.
