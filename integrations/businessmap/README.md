# Businessmap

Manage cards, boards, workspaces, comments, subtasks, relationships, blocking,
custom-field values, and logged time through the Businessmap API v2.

Connect with your API key from **My Account > API**, the account subdomain,
and the domain used to sign in (`kanbanize.com` or `businessmap.io`). Existing
connections default to `kanbanize.com`.

Use `get_current_user` to check the connected identity, `list_workspaces` and
`list_boards` to discover containers, and `get_board` to find matching workflow,
column, and lane IDs before creating or moving cards. Use `list_card_types`,
`list_users`, and `list_block_reasons` to discover IDs for card properties.

Card priority values are 1=Critical, 2=High, 3=Average, and 4=Low. Deadlines use
ISO 8601 datetimes with timezone offsets. `log_time` accepts hours or minutes
and converts them to the API's seconds. `list_cards` returns up to 200 cards
per state per page; `includeArchived` combines active and archived pages.

`manage_custom_fields` updates scalar text, number, date, and link fields; use
`null` to clear a value. Relationship `linkType` values remain 0=relative,
1=predecessor, and 2=successor.

## Events

Enable `board_events` with an API key that can manage webhooks. Hooks are
created automatically on accessible active Kanban boards for `card_changed`,
`comment_changed`, `subtask_changed`, and `board_changed`. An event may return
`{"boardId":1,"cardId":2,"userId":3,"company":"MyCompany"}`.
Businessmap does not supply delivery IDs; duplicate deliveries can be reported
separately. See the [event reference](https://knowledgebase.businessmap.io/hc/en-us/articles/360015393251-Businessmap-Webhooks)
and [API documentation](https://demo.kanbanize.com/openapi).
