# <img src="logo.webp" height="20"> Attio

Manage a customizable CRM workspace including records, lists, notes, tasks, and comments. Create, read, update, delete, and search records across standard and custom objects (people, companies, deals). Upsert records using unique attributes to avoid duplicates. Organize records into lists (e.g., sales pipelines) and manage list entries. Create and manage notes attached to records, assign and complete tasks, and handle threaded comments. Configure the data model by defining custom objects and attributes. Access workspace member information, meeting data, and call recording transcripts.

## Record events

Enable callbacks on a workspace-level OAuth connection or access token with `webhook:read-write`. Registration is automatic. `record_created`, `record_updated`, and `record_deleted` return `workspaceId`, `objectId`, and `recordId`; updates also include `attributeId` (for example, the ID of the changed Name attribute). The actor is included when available. Retries reuse the same event ID derived from Attio's delivery ID. See the [Attio webhook guide](https://docs.attio.com/rest-api/guides/webhooks) and [event specification](docs/SPEC.md#events).

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
