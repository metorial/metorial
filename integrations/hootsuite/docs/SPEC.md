# Hootsuite API contract

## Overview

Hootsuite is a social media management tool that brings scheduling, content creation, analytics, and social listening to one place. The REST API allows you to build applications that interact with Hootsuite and operates on the same data — when you perform API calls, the changes are reflected in the user interface.

## Authentication

Hootsuite uses OAuth 2.0 to authenticate and authorize end users to use your application. Users authenticated with the Hootsuite API are subject to the same permissions configured in the Hootsuite Web Dashboard.

**Prerequisites:** You need an approved Hootsuite Developer account and a registered application. You will be able to see the app's REST API Client ID and REST API Client Secret in the app's configuration page.

**Base URL:** `https://platform.hootsuite.com`

**Endpoints:**

- Authorization: `https://platform.hootsuite.com/oauth2/auth`
- Token: `https://platform.hootsuite.com/oauth2/token`

**Supported Grant Types:**

Hootsuite supports 2 main grant types (authorization_code and refresh_token) and 2 custom grant types (member_app and organization_app).

1. **Authorization Code** — Standard OAuth 2.0 flow for web server apps. The user is redirected to Hootsuite to authorize, then an authorization code is exchanged for an access token. Required parameters: `client_id`, `response_type=code`, `redirect_uri`, and `scope`.

2. **Refresh Token** — Used to refresh expired access tokens. Refresh tokens don't have an expiry but can only be used once. Each refresh returns a new access token and a new refresh token.

3. **Member App** (custom) — The member_app grant type can only be used to authenticate Hootsuite users who have your App installed. Requires `grant_type=member_app` and a `member_id` parameter.

4. **Organization App** (custom) — The organization_app grant type can only be used to authenticate a Hootsuite Organization that has your App installed. Organizations used for prescreen components must be on the Enterprise plan, and the Organization App installation must be configured by Hootsuite. Requires `grant_type=organization_app` and an `organization_id` parameter.

**Scopes:** The scope was previously `oob`; your app should now request the `offline` scope when implementing the OAuth 2.0 authorization code flow.

**Client Authentication:** Getting a token requires passing the client ID and client secret within a basic authorization header.

**Token Expiry:** Access tokens expire after approximately 3600 seconds (1 hour).

## Features

### Message Scheduling & Publishing

Use the Publishing API to schedule content to post to social media accounts on a specific date and time including media. Messages can be scheduled for one or more social profiles. You can include text, media attachments, location data, tags, and webhook URLs for status notifications. Messages can also be retrieved, approved, rejected, and deleted. The scheduled time must be in UTC, ISO-8601 format; missing or different timezones will not be accepted.

### Media Upload

You can upload images and videos to Hootsuite for use in scheduled messages. Depending on file size, it can take time for the uploaded media to finish processing; call the retrieve media upload status endpoint to ensure your file state is READY before including it in your message.

### Social Profile Management

Before scheduling a message, you need to know which social profile to target. You can retrieve the social profiles of the authenticated Hootsuite member. Social profiles represent connected social media accounts (e.g., Twitter, Facebook, Instagram, LinkedIn, Pinterest).

### Organization Management

The API provides endpoints for Members, Messages, Organizations, Social Profiles, and Teams. You can retrieve organizations, list organization members, manage their permissions, and view which social profiles an organization has access to.

### Team Management

You can create teams within an organization, add or remove members from teams, and retrieve team-accessible social profiles. You can retrieve the members in a team and an organization's social profiles that a team can access.

### Member Management

You can retrieve member details, invite new members to an organization, and manage member permissions at the organization and social profile level. Use the User Management API to onboard users into a Hootsuite instance using the SCIM provisioning standard.

### Link Shortening (Ow.ly)

Use the Ow.ly API to shorten links. Available to Enterprise Users only.

### User Info

You can retrieve the currently authenticated user's profile information and their associated organizations via the `/v1/me` endpoint.

## Events

`publishing` uses the existing member OAuth grant to poll [outbound messages](https://developer.hootsuite.com/api-reference/rest-api/retrieve-messages/). No webhook setup is required. The [Perch webhook reference](https://developer.hootsuite.com/perch/webhooks/) describes events but does not document request authentication; the separate Inbox CRM protocol does not apply to publishing.

`message_sent` (`message.sent`) and `message_failed` (`message.failed`) return `messageId`, `state`, `scheduledSendTime`, and optional `socialProfileId` and `postUrl`. Example: `{"messageId":"4138476039","state":"SEND_FAILED_PERMANENTLY","scheduledSendTime":"2026-12-21T12:15:00Z"}`. The event ID is `messageId:state`.

The 15-minute poll advances scheduled-time windows of up to one hour, with a one-hour settling delay, and resumes opaque cursors before advancing the window. It does not backfill messages scheduled before activation or revisit completed windows. Changes not visible at the time of the scan, including late failures and deletes during outages, cannot be recovered from this listing.
