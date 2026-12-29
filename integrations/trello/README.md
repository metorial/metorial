# <img src="https://provider-logos.metorial-cdn.com/trello.svg" height="20"> Trello

Create, read, update, and delete boards, lists, and cards for project management. Manage checklists, labels, custom fields, attachments, and comments on cards. Search across boards, cards, members, and organizations. Assign members to cards and boards, manage workspace memberships, and configure board settings and preferences. Track activity history via actions and manage member notifications. Set up webhooks to receive real-time notifications when boards, cards, lists, or other models change.

## Tools

### Add Attachment

Add a URL attachment to a Trello card. Use to link external resources, documents, or files to a card.

### Add Comment

Add a comment to a Trello card. Comments support markdown formatting.

### Get Activity

Retrieve the activity log (actions) for a board or card. Shows events like card creation, movement, comments, and member changes.

### Get Board Members

List all members of a Trello board. Use to discover member IDs for assigning to cards or managing board membership.

### Get Boards

List all boards accessible to the authenticated user, or boards belonging to a specific member or workspace. Use to discover board IDs needed by other tools.

### Get Card

Get detailed information about a single Trello card, including its description, members, attachments, due dates, and labels.

### Get Cards

Get cards from a specific list or an entire board. Returns card summaries including names, descriptions, due dates, and assigned members.

### Get Lists

Get all lists on a Trello board. Lists represent columns (e.g. "To Do", "In Progress", "Done"). Use to discover list IDs needed for creating or moving cards.

### Get Notifications

List Trello notifications for the authenticated user or another accessible member. Use to review recent card, board, and workspace activity without marking notifications read.

### Get Workspaces

List Trello workspaces accessible to the authenticated user, or retrieve one workspace by ID. Use to discover workspace IDs for board filtering and organization-owned boards.

### Manage Attachments

List, add URL attachments, or delete attachments on a Trello card. Use to inspect and manage external links attached to cards.

### Manage Board

Create, update, or delete a Trello board. Use to set up new boards, rename them, change descriptions, update preferences, or archive/delete boards.

### Manage Card Members

Add or remove member assignments on a Trello card. Use to assign team members to cards or remove them.

### Manage Card

Create, update, move, or delete a Trello card. Supports setting name, description, due dates, member assignments, labels, and position. Cards can be moved between lists by updating the listId.

### Manage Checklist

Create, delete checklists on cards, and add, update, or remove checklist items. Also retrieves all checklists with their items for a given card.

### Manage Comments

List, add, update, or delete Trello card comments. Use this for full comment lifecycle management on a card.

### Manage Custom Fields

List, create, update, or delete Trello custom fields on a board, and read or set custom field values on cards.

### Manage Labels

Get, create, update, or delete labels on a Trello board. Also assign or remove labels from cards.

### Manage List

Create, update, or archive a list on a Trello board. Lists represent columns on a board (e.g. "To Do", "Doing", "Done").

### Search

Search across Trello boards and cards. Supports full-text search with optional filtering by board and model type.

## Board card events

Find an accessible board with Get Boards, then enable Card Created, Card
Updated, or Card Comment Posted for that board. Card Created also covers
copied cards. The connected Trello token must have read access and may be
obtained through OAuth or the authorize route.

The [board's action history](https://developer.atlassian.com/cloud/trello/guides/rest-api/action-types/)
is checked every 15 minutes without historical backfill. Example:
`{"event":"commentCard","boardId":"4d5ea62fd76aa1136000000c","cardId":"51a79e72dbb7e23c7c003778","data":{"text":"Ready to review"}}`.
The board and action IDs identify a retry of the same event. Only supported
actions visible in the history are emitted; activity that ages out or is
indexed late may be missed.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
