# MotherDuck integration specification

## Source of truth

Lookout compares this integration with MotherDuck's official remote MCP surface. That remote service is a specification and drift source only; production tools do not call or pipe invocations to it.

- MCP overview: https://motherduck.com/docs/sql-reference/mcp/
- PostgreSQL endpoint: https://motherduck.com/blog/motherduck-now-speaks-postgres/
- MotherDuck SQL reference: https://motherduck.com/docs/sql-reference/motherduck-sql-reference/
- Dives: https://motherduck.com/docs/category/dives/
- Flights: https://motherduck.com/docs/category/flights/
- Guides: https://motherduck.com/docs/category/guides/

## Authentication and transport

Users provide a MotherDuck access token and the region of their account. The integration connects with TLS to the documented regional PostgreSQL endpoint as user `postgres`, using the access token as its password. Account-level calls use MotherDuck's documented `md:` default-database context; tools with a database argument connect to that database directly.

## Tool parity

The 35 official MCP tools with supported native implementations preserve their documented keys and input parameters. They use SQL, MotherDuck metadata functions, or documented `MD_*` table functions. A thirty-sixth local read-only tool, `get_current_user`, exposes stable authenticated user, organization, and region identity through `MD_USER_INFO()` and is designated as an owned capability in Lookout. Client-side behavior is limited to output shaping, keyword filtering, safe read-only SQL validation, targeted text edits, and combining documented native responses.

The following MCP server orchestration capabilities have no documented native equivalent and are omitted instead of publishing tools that cannot succeed or using an invented endpoint:

- documentation question answering (`ask_docs_question`)
- generated Dive instructions (`get_dive_guide`)
- generated Flight instructions (`get_flight_guide`)
- Dive query analysis plus automatic organization sharing (`share_dive_data`)

Native `MD_CREATE_DIVE` and `MD_UPDATE_DIVE_CONTENT` do not perform the remote server's code-validation and database-analysis pass. Successful mutation responses include a warning about that difference.

## Events

The `database_snapshots` group polls [DATABASE_SNAPSHOTS](https://motherduck.com/docs/sql-reference/motherduck-sql-reference/md_information_schema/database_snapshots/) through the [PostgreSQL endpoint](https://motherduck.com/docs/sql-reference/postgres-endpoint/). Enable `snapshot_created` on an access-token connection. No database changes, Flight setup, or extra permissions are requested; only snapshots visible to that identity are read. This is a snapshot event, not an individual SQL write event. MotherDuck's own [SQL triggers](https://motherduck.com/docs/sql-reference/motherduck-sql-reference/create-trigger/) execute SQL inside the database and are not webhook subscriptions.

The `snapshot.created` output includes the database ID and name, snapshot ID and nullable name, creation timestamp, and owner ID. For example:

```json
{"databaseId":"3a061f36-30d3-4f34-991e-dadd66de1b8c","databaseName":"example_db","snapshotId":"20000000-0000-4000-8000-000000000001","snapshotName":null,"createdAt":"2026-01-27T15:01:00.123456Z","ownerUserId":"4a061f36-30d3-4f34-991e-dadd66de1b8c"}
```

The database and snapshot IDs together are the event ID and deduplication key. After an initial checkpoint with no backfill, durable polling state tracks timestamps at microsecond precision, with snapshot and database IDs breaking ties. Checks run about every 15 minutes, use a two-minute settlement delay, and process at most 200 snapshots in each check, resuming after the last processed snapshot if more remain. Visibility and [snapshot retention](https://motherduck.com/docs/concepts/database-and-storage/snapshots/) bound catch-up; with zero history retention, only the active snapshot is visible. Snapshots that disappear before a poll or become visible after their checkpoint can be missed. Live delivery has not been verified.
