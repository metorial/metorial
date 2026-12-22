# <img src="https://provider-logos.metorial-cdn.com/twitter.svg" height="20"> Twitter

Create, read, delete, and search posts (tweets) on Twitter/X. Manage user profiles, follows, blocks, and mutes. Send, read, and delete direct messages in one-to-one and group conversations. Access home, user, and mentions timelines. Like, retweet, bookmark, and quote posts. Create and manage curated lists of accounts. Search recent posts using advanced query operators for keywords, hashtags, mentions, dates, and more. Upload image and subtitle media for post and direct message attachments. Retrieve engagement metrics including impressions, likes, and replies.

## Tools

### Create Post

Create a new post (tweet) on Twitter/X. Supports plain text posts, replies to existing posts, quote posts, posts with media attachments, and polls.

### Delete Post

Delete an existing post (tweet) on Twitter/X. Only the author of the post can delete it.

### Delete Direct Message

Delete a direct message event for the authenticated user.

### Get Direct Messages

Retrieve direct message events. Fetch all recent DM events for the authenticated user or messages from a specific conversation.

### Get Post

Retrieve one or more posts by their IDs. Returns full post details including text, author, metrics, and metadata.

### Get Timeline

Retrieve a user's timeline, mentions, or home timeline. Use this to read recent posts from a specific user, posts mentioning a user, or the authenticated user's chronological home feed.

### Get User

Look up Twitter/X user profiles. Retrieve by user ID, username, or get the authenticated user's own profile. Returns profile details, bio, metrics (followers, following, post count), and account status.

### Manage Block & Mute

Block, unblock, mute, or unmute a user, or list blocked/muted users.

### Manage Bookmark

Add, remove, or list bookmarked posts for the authenticated user.

### Manage Follow

Follow or unfollow a user, or retrieve a user's followers or following list.

### Manage Like

Like or unlike a post, retrieve a user's liked posts, or get users who liked a specific post.

### Manage List

Create, update, delete Twitter/X lists, manage list members, or retrieve list details, members, and posts. A single tool for all list operations.

### Manage Reply Visibility

Hide or unhide a reply to one of your posts. Hidden replies are still accessible but not shown by default in the conversation thread.

### Manage Retweet

Retweet or undo a retweet of a post, or retrieve users who retweeted a specific post.

### Search Posts

Search for recent posts on Twitter/X using a query. Supports Twitter's powerful search operators including keywords, hashtags, mentions, language filters, and boolean logic.

### Send Direct Message

Send a direct message to a user or into an existing conversation. Can also create a new group conversation with an initial message and optionally attach uploaded media.

### Upload Media

Upload image or subtitle media for use in posts and direct messages, or check upload processing status.

## Events

Enable the `new_mention` callback with an X OAuth user connection. Every
15 minutes it checks that account's mentions timeline for new posts. The
first check does not replay existing mentions. Events identify the mentioning
post and the mentioned account; their IDs remain stable across retries.

An app-only bearer token cannot enable this callback. X API reads can incur
charges. See the [X mentions reference](https://docs.x.com/x-api/users/get-mentions)
and [the event specification](docs/SPEC.md#events) for an example and
coverage limits.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
