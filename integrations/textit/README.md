# TextIt

Manage contacts, groups, custom fields, and global variables. Send individual messages or multilingual broadcasts, start conversational flows, inspect run results and asynchronous status, configure campaign events, and assign, annotate, close, or reopen support tickets.

Read tools discover labels, fields, globals, topics, workspace users, broadcasts, flow starts, campaign events, channels, and current workspace identity. List tools return one page with `hasMore` and `nextCursor`; pass that cursor with the same filters to continue. Message media references remain metadata and are not downloaded by list tools.

Authenticate with a TextIt API token from your workspace API documentation page. The connection uses HTTPS at `https://textit.com/api/v2`.

## Events

Incoming messages (`message_received`), completed flow runs (`flow_run_completed`), and new contacts (`contact_created`) are checked every 15 minutes. The first check only sets a baseline. No setup is required. A backlog is processed up to one hour of activity per check, and a very busy hour can take several checks.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).
