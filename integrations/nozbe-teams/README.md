# Nozbe Teams

Manage Nozbe projects, tasks, comments, and tags. Discover authorized spaces and members, organize project sections, assign tasks, set due dates and priority, and track time. List tag assignments to remove existing task labels. List results support filtering, sorting, and pagination.

Create an API token in Settings → API tokens. Space tokens access one space; global tokens access all authorized spaces. See the [API specification](./docs/SPEC.md) for supported tools and official documentation.

## Events

Enable `task_activity` on a Nozbe API-token connection. `task_event_recorded`
checks for accessible task activity every 15 minutes. A typical output is
`{"eventId":"TaskEvent0000001","taskId":"TaskIdent0000001","authorId":"NozbeUser0000001","occurredAt":"2026-12-19T12:00:10.000Z","change":"task changed"}`.
The Nozbe event ID identifies retries. See the [API event schema](https://api4.nozbe.com/v1/api/openapi.yaml)
and [polling limits](./docs/SPEC.md#events).

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
