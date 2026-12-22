# Twitter/X Integration Specification

## Overview

Twitter/X is a social media platform for public microblogging, direct messaging, and real-time public conversation. The X API (v2) provides programmatic access to read and publish posts, manage users and relationships, search content, access trends, handle direct messages, and stream real-time data. The [X API pricing reference](https://docs.x.com/x-api/getting-started/pricing) describes pay-per-usage access and credit limits.

## Authentication

This integration supports two authentication methods:

### 1. OAuth 2.0 Authorization Code Flow with PKCE (Recommended)

OAuth 2.0 is the modern standard for authentication and is recommended for all new development. It handles both public and private user data. This is used when acting on behalf of a user with fine-grained scopes.

- **Authorization URL:** `https://x.com/i/oauth2/authorize`
- **Token URL:** `https://api.x.com/2/oauth2/token`
- **Revoke URL:** `https://api.x.com/2/oauth2/revoke`
- **Grant type:** Authorization Code with PKCE
- **Credentials required:** OAuth 2.0 Client ID and Client Secret (obtained from Developer Portal app settings after enabling OAuth 2.0)
- **Redirect URI:** Must be configured in the Developer Portal under User Authentication Settings

Scopes allow you to set granular access for your App so that your App only has the permissions that it needs. Available scopes include:

- `tweet.read` – Read posts
- `tweet.write` – Create/delete posts
- `tweet.moderate.write` – Hide/unhide replies
- `users.read` – Read user profile info
- `users.email` – Read user email address
- `follows.read` – Read follows
- `follows.write` – Follow/unfollow users
- `like.read` – Read likes
- `like.write` – Like/unlike posts
- `dm.read` – Read direct messages
- `dm.write` – Send direct messages
- `list.read` – Read lists
- `list.write` – Manage lists
- `media.write` – Upload media
- `offline.access` – Obtain a refresh token
- `space.read` – Read Spaces
- `bookmark.read` – Read bookmarks
- `bookmark.write` – Manage bookmarks
- `block.read` – Read blocks
- `block.write` – Block/unblock users
- `mute.read` – Read mutes
- `mute.write` – Mute/unmute users

Access tokens from the Authorization Code Flow with PKCE expire after two hours
by default. Request `offline.access` to obtain a refresh token for ongoing access.

### 2. OAuth 2.0 Bearer Token (App-Only)

OAuth 2.0 Bearer Token allows you to make API requests on behalf of your Twitter developer App. This authentication method is also sometimes referred to as "application-only authentication" because the credentials you send as part of the request give the API context about your developer App.

- Bearer token authentication is the simplest approach for accessing public data without user context. Use this when you're building tools that only need public information.
- A Bearer Token can be generated in the Developer Portal or programmatically using your API Key and Secret.

### Getting Started

Register for a Twitter Developer account at developer.twitter.com. Following approval, create a project and an application under the Developer Portal. This allows for the generation of API keys and access tokens necessary for authenticating requests.

## Features

### Post Management

Create, retrieve, delete, and search posts (tweets). Supports creating threaded posts (replies), quote posts, polls, and posts with media attachments. Search, retrieve, and publish posts. Access timelines, threads, and quote posts. Posts can include text up to 280 characters, images, videos, GIFs, and polls. The full-archive search feature allows searching posts back to 2006 (higher tiers only).

### User Management

Look up users, manage follows, blocks, and mutes. Retrieve user profiles, follower/following lists, and engagement metrics. Manage relationships (follow, unfollow, block, unblock, mute, unmute) on behalf of authenticated users.

### Timelines

Access a user's home timeline, user post timeline, mentions timeline, and reverse chronological timeline. Timelines return posts with configurable fields and expansions to control the data included in responses.

### Direct Messages

Send and receive private messages. Create new conversations, send messages in existing conversations, and retrieve message history. Supports one-to-one and group conversations.

### Lists

Create and manage curated lists of accounts. Add or remove members, follow/unfollow lists, and retrieve list details and membership.

### Bookmarks

Save and manage bookmarked posts for the authenticated user. Create and remove bookmarks and retrieve a user's bookmarked posts.

### Likes and Retweets

Like/unlike posts and retweet/undo retweet on behalf of an authenticated user. Retrieve users who liked or retweeted a specific post.

### Search and Filtering

Search for recent or historical posts using a powerful query language with operators for keywords, hashtags, mentions, URLs, language, author, conversation ID, and more. Build queries with operators for users, keywords, dates, and more.

### Trends

Access trending topics by location. Retrieve what is trending in specific geographic areas.

### Spaces

Find live audio conversations and their participants. Look up Spaces by ID, creator, or keyword.

### Filtered Stream

Receive posts in near real-time matching predefined rules via a persistent streaming connection. Define up to 1,000 filtering rules to receive only matching posts. Rules use the same query operators as search and can be added or removed without disconnecting. Useful for monitoring keywords, accounts, or topics at scale.

- Only available on paid tiers.

### Engagement Metrics

Access engagement metrics including impressions, likes, reposts, replies, and video views. Available as additional fields on post objects.

### Media Upload

Upload images, videos, and GIFs for attaching to posts. Media is uploaded separately and then referenced by media ID when creating a post.

## Events

Enable `new_mention` in the `mentions_timeline` group for an OAuth 2.0 user
connection with `tweet.read` and `users.read`. No account ID selection is needed:
the account is resolved from the connection. App-only tokens cannot enable this
callback. The first check starts a baseline without replaying older posts.

Event type: `mention.created`. The event ID combines the mentioned user ID and
the original Post ID from X's edit history (or the current Post ID if no
history is returned). `postId` identifies the observed version of the post.
Polling occurs every 15 minutes, with a two-minute indexing delay and
15-minute overlap. The overlap suppresses repeated observations of the same
post.

Example output:

```json
{
  "postId": "1234567890123456789",
  "originalPostId": "1234567890123456789",
  "mentionedUserId": "2244994945",
  "authorId": "1111111111",
  "conversationId": "1234567890123456789",
  "createdAt": "2026-10-12T12:05:10.000Z",
  "postUrl": "https://x.com/i/status/1234567890123456789"
}
```

The callback uses the [mentions timeline](https://docs.x.com/x-api/users/get-mentions),
which includes replies and quote Posts when X returns them. It does not report
direct messages, deletions, or edits as distinct event types. X exposes only the
[most recent 800 mentions](https://docs.x.com/x-api/posts/timelines/introduction);
gaps are possible after outages, heavy activity, or late indexing. A failed
check does not advance its checkpoint. Reads can incur [X API charges](https://docs.x.com/x-api/getting-started/pricing).

X's [Activity API webhooks](https://docs.x.com/x-api/webhooks/introduction)
and filtered HTTP stream are not used by this callback.
