# <img src="https://provider-logos.metorial-cdn.com/front.svg" height="20"> Front

Manage shared inboxes and team-based communication across email, SMS, chat, and social media. List, read, reply to, and manage conversations including assignment, status, tags, followers, links, reminders, custom fields, and inbox moves. Send messages through Front channels, manage contacts, merge duplicate contacts, manage accounts, create tags, attach links, add internal comments, discover inboxes and channels, manage teams and teammates, work with message templates, request analytics reports/exports, read knowledge base content, and listen for webhook events.

## Tools

### Add Comment

Add an internal comment to a conversation or reply to an existing comment. Comments are visible only to teammates, not external contacts. Supports @mentions by including teammate handles in the body.

### List Channels

List Front channels available in the company. Use this to find channel IDs or addresses for sending new outbound messages.

### Create Analytics Export

Create a new analytics data export for a specified time range. Exports can be used to extract analytics data for BI tools or data warehouses. The export is processed asynchronously — use the returned export ID to check status.

### Get Conversation

Retrieve detailed information about a specific conversation, including its messages, tags, assignee, and status. Optionally includes the conversation's messages.

### List Knowledge Bases

List all knowledge bases in Front. Knowledge bases contain organized articles and categories for self-service support.

### List Conversations

List and search conversations in Front. Retrieve conversations with optional filtering by search query, and paginate through results. Use this to find conversations matching specific criteria or to browse recent conversations.

### List Events

List recent events across the company or for a specific conversation. Events track actions like assignments, messages, tags, comments, and status changes. Useful for auditing activity or building activity feeds.

### List Accounts

List company/organization accounts in Front with optional pagination and sorting.

### List Contacts

List and search contacts in Front. Supports filtering by search query and pagination.

### Merge Contacts

Merge duplicate Front contacts into one contact. Front deletes the merged-in contacts and preserves handles, groups, links, and notes on the surviving contact.

### List Inboxes

List all inboxes (shared and private) available in Front. Optionally includes channels and conversations for each inbox.

### List Links

List links that connect Front conversations to items in external systems (e.g., tickets, orders, feature requests).

### List Message Templates

List reusable message templates available in Front. Templates can be used as starting points for common replies.

### List Tags

List all tags in Front at the company level. Tags are used to classify and organize conversations.

### List Teammates

List all teammates (users) in the Front company. Returns each teammate's profile including email, name, availability status, and admin role.

### List Teams

List all teams (workspaces) in Front with their members and inbox assignments.

### Send Message

Send a new outbound message or reply to an existing conversation. When providing a channelId, creates a new conversation. When providing a conversationId, sends a reply in that conversation. Requires the **Send** permission.

### Reply to Conversation

Send a reply to an existing Front conversation. The reply will be sent to the conversation's recipients. Requires the **Send** permission.

### Update Conversation

Update a conversation's properties including status, assignee, tags, followers, links, reminders, description, custom fields, and inbox. Supports assigning/unassigning teammates, archiving, reopening, trashing, restoring, adding/removing tags and links, and managing followers — all in a single flexible operation.

## Triggers

Connect a Front company with an API token or OAuth grant that can list company
events (`events:*:read`) and enable Conversation Assigned (`assign`) or Message
Received (`inbound`). No webhook setup is needed.
[Front event reference](https://dev.frontapp.com/reference/events)

Example: `{"companyId":"cmp_abc","eventId":"evt_55c8c149","conversationId":"cnv_55c8c149","teammateId":"tea_55c8c149","emittedAt":1453770984.123}`.
The company and Front event ID identify retries. Polling runs every 15 minutes,
without initial backfill. Catch-up depends on what Front still exposes through
the connected credential; busy periods can delay delivery.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
