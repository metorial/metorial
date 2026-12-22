# Rootly API capabilities

The integration exposes 27 tools through Rootly's HTTPS JSON:API service at `https://api.rootly.com/v1`. Requests use Bearer API-key authentication and `application/vnd.api+json`.

## Authentication and access

Create an API key under Organization Settings > API Keys. Global keys use their assigned Incident Response and On-Call roles; Team keys are restricted to their team's scope; Personal keys inherit their user's permissions. A key does not guarantee organization-wide visibility or write access. Connecting reads `/users/me` to establish the current user's identity.

## Available operations

| Capability | Tools | Provider routes |
| --- | --- | --- |
| Incidents | list, get, create, update, delete | `/incidents`, `/incidents/{id}` |
| Alerts | list, get, create, acknowledge, resolve | `/alerts`, `/alerts/{id}`, POST `/alerts/{id}/acknowledge`, POST `/alerts/{id}/resolve` |
| Action items | list across incidents or within one incident, get, create, update, delete | `/action_items`, `/action_items/{id}`, `/incidents/{id}/action_items` |
| Heartbeats | list, create, get/update/delete through `manage_heartbeat` | `/heartbeats`, `/heartbeats/{id}` |
| Identity | current user, users | `/users/me`, `/users` |
| Response configuration | current on-call coverage, schedules, escalation policies, services, teams, workflows, severities, environments | `/oncalls`, `/schedules`, `/escalation_policies`, `/services`, `/teams`, `/workflows`, `/severities`, `/environments` |

Configuration collection tools are read-only. The integration does not expose schedule edits, workflow execution, routing changes, dashboards, playbooks, or status-page management.

## Contracts and effects

Ordinary lists use `page[number]` and `page[size]` and require the documented metadata and links envelope. Outputs report the number returned, optional totals/page fields, and requested related resources. Current on-call coverage is unpaginated upstream; the existing page inputs slice its complete response locally. Alert search and sorting and action-item search apply within the fetched page. The incident-scoped action-item endpoint also lacks provider status filtering and sorting: these apply within the returned page, and filtered totals are omitted. Organization-wide action-item status filtering and sorting remain provider operations.

Incident creation defaults to a normal public incident unless specified. Test and scheduled incident kinds remain available, with scheduled start/end fields and additional scheduled lifecycle statuses. Updating an incident first reads its current kind and privacy, preserves omitted settings, and rejects conversion from private to public. Action-item assignee inputs retain their string form and are sent as numeric provider user IDs. Updates verify that the action item belongs to the supplied incident before using the current global update route.

Alerts can trigger notifications and incident automation. Open alerts cannot be acknowledged. Acknowledgement and resolution require confirmed provider states, and resolution explicitly sets `resolve_related_incidents=false`. Heartbeat creation requires a notification target and alert summary even when disabled; `enabled=false` disables missed-ping alerts. Returned heartbeat details omit the ping bearer secret. Incident, action-item and heartbeat deletion permanently removes the selected record. Writes require their documented HTTP status and resource type/identity; provider errors retain safe status and retry/rate-limit metadata without credential-bearing payloads.

## Events

Enable the incident events with an organization API key that has permission to list, create, read, and delete [outgoing webhook endpoints](https://docs.rootly.com/api-reference/webhooksendpoints/creates-a-webhook-endpoint). Each new endpoint is [read back](https://docs.rootly.com/api-reference/webhooksendpoints/retrieves-a-webhook-endpoint) before activation. If creation returns no usable endpoint ID, the integration removes an endpoint only when it finds exactly one with the generated name and callback URL. If cleanup cannot be confirmed, the error names the endpoint to check in Settings → Webhooks. Rootly [returns 404 for hidden endpoints too](https://docs.rootly.com/api-reference/webhooksendpoints/delete-a-webhook-endpoint), so a 404 does not confirm removal.

Supported payloads are [`incident.created`, `incident.updated`, and `incident.resolved`](https://docs.rootly.com/configuration/event-payloads#incident) for non-private incidents. The stable Rootly `event.id` is used as the event ID across retries. A creation, for example, emits `{"incidentId":"b7eed587-50e6-44fe-b010-7a2bb05d737a","status":"started","issuedAt":"2022-11-27T19:44:33.633-08:00","incident":{"id":"b7eed587-50e6-44fe-b010-7a2bb05d737a","title":"Sparkling Frost","private":false,"status":"started"}}`. Rootly expects a 2xx acknowledgement within five seconds and [retries up to three times](https://docs.rootly.com/configuration/webhooks#delivery-retries-and-auto-disable). Signing timestamps more than ten minutes from receipt are not accepted. Sustained failures can pause retries or disable the endpoint.

## Official references

- [API overview and key scopes](https://docs.rootly.com/api-reference/overview)
- [Incident creation](https://docs.rootly.com/api-reference/incidents/creates-an-incident)
- [Alert acknowledgement](https://docs.rootly.com/api-reference/alerts/acknowledges-an-alert)
- [Alert resolution](https://docs.rootly.com/api-reference/alerts/resolves-an-alert)
- [Action-item creation](https://docs.rootly.com/api-reference/incidentactionitems/creates-an-incident-action-item)
- [Heartbeat creation](https://docs.rootly.com/api-reference/heartbeats/creates-a-heartbeat)
- [Current user](https://docs.rootly.com/api-reference/users/get-current-user)
- [Official TypeScript SDK](https://docs.rootly.com/integrations/typescript-sdk) and [generated endpoint contracts](https://github.com/rootlyhq/rootly-ts/blob/master/src/generated/schema.d.ts)
