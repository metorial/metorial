# <img src="https://provider-logos.metorial-cdn.com/1password.png" height="20"> 1password

Manage passwords and credentials stored in encrypted vaults through the 1Password Connect Server API. Create, read, update, delete, list, and search vault items; inspect vault metadata; download item files; generate passwords; and check Connect server health.

## Administrative events

Enable the Account Administrative Lifecycle group on a 1Password Business
Events API Token connection with the **Audit events** feature enabled, and
select the account region (US by default). Connect and Service Account tokens
cannot read this feed. The group supports user activation, reactivation,
suspension, and deletion, plus group member joins, departures, and role changes.

Example output:
`{"eventId":"56YE2TYN2VFYRLNSHKPW5NVT5E","accountId":"M4E2SWNZAZFTRGQGDNS2E5A4MU","occurredAt":"2026-12-21T00:00:00Z","objectType":"user","action":"suspend","userId":"K6VFYDCJKHGGDI7QFAXX65LCDY"}`.
The region, account, and event UUID identify retries of the same event.
Polling starts without backfill and runs every 15 minutes; the feed retains
120 days. This uses the existing legacy token connection, which 1Password
will stop supporting June 30, 2027. See the [audit event catalog](https://developer.1password.com/docs/events-api/audit-events/)
and [migration notice](https://developer.1password.com/docs/events-api/legacy/).

## Tools

### Create Item

Create a new item in a 1Password vault. Supports creating logins, passwords, API credentials, secure notes, and other item types with custom fields, sections, URLs, and tags.

### Delete Item

Delete an item from a 1Password vault. This permanently removes the item and cannot be undone. To archive an item instead, use the Update Item tool with a patch operation to set the state.

### Get File Metadata

Retrieve metadata for a specific file attachment on a 1Password item without downloading file bytes.

### Generate Password

Generate a secure password using 1Password's password generator. Creates a temporary PASSWORD item in the specified vault with a generated password field, retrieves the generated value, then deletes the temporary item. Supports configuring length, character sets, and excluded characters.

### Get File Content

Download a file stored on a 1Password item. Use Get Item or List Files first to discover file IDs and names attached to an item.

### Get Item

Retrieve the full details of a specific item from a vault, including all fields, sections, files, and metadata. Use this to read passwords, API keys, notes, and other secrets stored in 1Password.

### Get Prometheus Metrics

Download Prometheus metrics from the 1Password Connect server as a text file.

### Get Server Heartbeat

Ping the 1Password Connect server heartbeat endpoint to verify the server is reachable.

### Get Server Health

Check the health and status of the 1Password Connect server, including its version and the status of dependent services. Useful for verifying connectivity and diagnosing issues.

### Get Vault

Retrieve metadata for a specific vault accessible to the Connect token.

### List API Activity

List recent API activity recorded by the 1Password Connect server, including action, result, actor, and affected resource metadata.

### List Files

List file attachments on a 1Password item. Returns metadata only.

### List Items

List items stored in a specific vault. Returns item summaries including titles, categories, tags, and URLs. Use the filter parameter to search by title or tag. For full item details including field values, use the Get Item tool.

### List Vaults

List all vaults accessible with the current credentials. Returns vault names, IDs, item counts, and metadata. Use this to discover available vaults before listing or managing items within them.

### Search Items

Search for items across one or all accessible vaults using title or tag filters. Returns matching item summaries. Useful for finding items when you don't know which vault they're in.

### Update Item

Update an existing item in a 1Password vault. Supports changing the title, tags, favorite status, URLs, and adding/updating/removing individual fields using JSON Patch operations. For simple updates, use the convenience fields. For advanced modifications, provide patch operations directly.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
