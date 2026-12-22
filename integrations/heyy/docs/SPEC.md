# Heyy Integration

## Authentication

Create a bearer API key in your Heyy workspace under [Settings → API Keys](https://app.heyy.io/settings/api-keys). Connection profile verification retrieves the workspace (`GET /workspace`). Heyy documents the same keys and bearer header for v2 and v3.

- [API v3 authentication](https://docs.heyy.io/api-reference/v3/authentication)

## Supported workflows

All requests use `https://api.heyy.io/v3`. Heyy's [versioning notice](https://docs.heyy.io/api-reference/v3/versioning) scheduled API v2 retirement for November 1, 2026.

| Tool | Requests |
| - | - |
| `get_business_info`, `get_workspace` | `GET /workspace` |
| `list_contacts`, `get_contact` | `POST /contacts/search`, `GET /contacts/{id}` |
| `create_contact`, `update_contact`, `delete_contact` | `POST /contacts`, `PUT` / `DELETE /contacts/{id}`, `POST` / `DELETE /contacts/{id}/labels`, label and attribute search |
| `send_whatsapp_message` | `POST /messages/send`, `POST /messages/send_template`, `GET /message_templates/{id}` |
| `list_channels`, `list_message_templates` | `POST /channels/search`, `POST /message_templates/search` |
| `create_broadcast`, `list_broadcasts`, `start_broadcast`, `add_broadcast_recipients` | `/campaigns`, `/campaigns/search`, `/campaigns/{id}/start`, `/campaigns/{id}/recipients` |
| `list_chats`, `get_chat`, `update_chat` | `POST /chats/search`, `GET /chats/{id}`, chat status, read state, and assignment actions |
| `list_workflows`, `trigger_workflow` | `POST /automations/search`, `POST /contacts/search`, `POST /automations/{id}/trigger` |

Search endpoints are paged from 0 with at most 100 records per page. Tools that return a whole collection stop with an error above 5,000 records.

## Differences from API v2

- There is no business endpoint; business email, phone number, and address are no longer available.
- Contact labels and attributes are assigned by ID. Names are resolved to existing records; missing ones are not created.
- Campaigns take an automation ID and have no channel, message template, or start media ID.
- Automations are triggered by contact ID, so a matching contact must exist. Workflow listing can filter on the channel in the automation trigger, and counts the automations that filter leaves out.
- Campaign recipients have no record ID or status of their own.
- Contact and chat changes can take several requests and are not applied atomically; a later failure reports what was applied.
- `update_contact` adds labels unless `replaceLabels` is true. It resends existing attribute values with the changed ones, because the v3 contract does not say whether an attribute list is merged or replaced.

File upload, message-template creation, campaign editing, webhook management, and AI employee configuration are not exposed by this package.

## Events

`message_received` registers a v3 API webhook for `message.received` on each channel and removes it on disable. Deliveries are unsigned and are checked against a per-registration secret in the receive URL.

## Provider references

- [v3 OpenAPI contract](https://docs.heyy.io/api-reference/openapi-v3.json)
- [Pagination](https://docs.heyy.io/api-reference/v3/pagination), [query filters](https://docs.heyy.io/api-reference/v3/query), [sorting](https://docs.heyy.io/api-reference/v3/sort-by)
- [Errors](https://docs.heyy.io/api-reference/v3/error-handling), [rate limits](https://docs.heyy.io/api-reference/v3/rate-limiting)
