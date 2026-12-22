# <img src="https://provider-logos.metorial-cdn.com/granola.svg" height="20"> Granola

Read accessible Granola meeting folders, browse meeting-note metadata, retrieve summaries and meeting context in batches, and page through complete meeting transcripts.

## Authentication

Create a personal or workspace API key in the Granola desktop app under **Settings > Connectors > API keys**. The connection stores the trimmed key and sends it as a bearer token to Granola's public API.

API access and the notes visible to a key depend on the workspace plan, the key type, the selected note-access scopes, and workspace administrator settings. Keep API keys secret and revoke them from Granola if they are exposed.

## Tools

- `list_meeting_folders` — list accessible folders and their parent-folder relationships.
- `list_meetings` — browse meeting metadata with date, folder, and cursor filters.
- `get_meetings` — retrieve detailed summaries, attendees, calendar context, folder membership, and available private notes for up to 10 meetings in input order.
- `get_meeting_transcript` — page through a complete transcript with speaker and timing metadata.

`list_meetings` intentionally returns summary metadata only. Pass selected IDs to `get_meetings` instead of fetching every listed meeting, and call `get_meeting_transcript` only when transcript content is needed.

## Meeting note events

On Granola Business or Enterprise, enable `note_generated`, `note_edited`, or `note_access_granted` and select the note scope supported by the connected key: Personal, Public, both, or Workspace. The integration registers a [Granola webhook](https://docs.granola.ai/webhooks) automatically. Events include a note ID and time but no note content; use `get_meetings` to fetch the note if the key still has access.

## Limits and availability

- Granola documents a burst capacity of 25 requests per five-second window and a sustained rate of 5 requests per second (300 per minute). Respect `Retry-After` on `429` responses.
- The public API returns only notes with generated AI summaries and transcripts. Notes that are inaccessible, unsummarized, or still processing may not appear in lists and may return `404` when requested directly.
- Private notes are returned only when Granola makes them available to the authenticated key; shared-note and workspace-scoped access can return `null`.
- The tools are read-only and do not proxy Granola's remote MCP server or create or update notes. Granola can disable a webhook after four days of failed delivery attempts and does not replay events missed while disabled.

See the [Granola API documentation](https://docs.granola.ai/introduction) and [official OpenAPI document](https://docs.granola.ai/api-reference/openapi.json) for the provider contract.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
