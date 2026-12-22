# Hotjar Integration Specification

## Overview

Hotjar is a behavior analytics and user feedback platform that provides heatmaps, session recordings, and surveys to help understand how users interact with websites. Its API allows programmatic access to survey response data and user data management (lookup and deletion) for privacy compliance. The API is available on Observe and Ask Scale plans only.

## Authentication

Hotjar uses a combination of API keys and the OAuth 2.0 client credentials flow for authentication. API keys are generated from within the Hotjar app and consist of a client ID and a client secret. To use the API, you must first send a request to the token endpoint with the client ID and client secret to obtain a bearer token.

**Steps to authenticate:**

1. Only users with Admin permissions in their Hotjar Organization can create API credentials. Navigate to Settings > API in the Hotjar app.
2. Select the Organization, enter a credential name, and select the scope (which limits the API feature access).
3. To obtain an access token, send an HTTP POST request to `https://api.hotjar.io/v1/oauth/token` with `Content-Type: application/x-www-form-urlencoded` and the following parameters: `grant_type=client_credentials`, `client_id`, and `client_secret`. The response includes an `access_token`, `token_type` (Bearer), and `expires_in` (3600 seconds).
4. Include the bearer token in subsequent API requests via the `Authorization: Bearer <token>` HTTP header. The API base URL is `api.hotjar.io`.

**Important considerations:**

- Hotjar API keys automatically expire after one year and cannot be extended. You must generate new credentials before expiration.
- Access tokens expire after 1 hour (3600 seconds) and must be refreshed by requesting a new token.
- Ask Scale customers can access Survey responses export, User lookup, and deletion request features. Observe Scale customers can access User lookup and deletion request features.

## Features

### Survey Response Export

The API lets you automatically export survey response data to your preferred analysis tool. You can list surveys for a site and retrieve their responses.

- Requires a `site_id`, which can be found in the Sites & Organizations page.
- An optional `with_questions` flag controls whether question information is included in the response.
- Responses are sorted by creation date in descending order. It is not currently possible to filter responses (e.g., by date).
- Available on Ask Scale plans only.

### User Lookup and Deletion

You can perform user lookup and deletion requests to automate GDPR and user privacy obligations.

- Lookup/deletion can be performed by providing the user's email address (`data_subject_email`) and/or a mapping of site IDs to user IDs (`data_subject_site_id_to_user_id_map`).
- A `delete_all_hits` boolean flag controls whether found data is immediately deleted.
- If `delete_all_hits` is false, an email with a data report link is sent to the data subject's email and the default recipient address, mimicking the web application's User Lookup tool behavior.
- Available on Observe and Ask Scale plans.

## Events

### Survey Response Created (`survey_response.created`)

Enable the event with Ask Scale survey API access, then select the site and
survey to watch. Find the site ID in the Surveys URL and the survey ID using
List Surveys. The first check starts watching without backfilling history;
subsequent checks are spaced at least 15 minutes apart and allow a 15-minute
delay for visibility. The event is keyed by site, survey, and response ID.

Example: `{"siteId":"123456","surveyId":"survey_f5937a53-674a-43d1-b4b7-ada420568ebf","responseId":"response_f8ccb724-8110-48d0-8715-2138be7a9c06","createdAt":"2023-02-23T11:39:51.473Z","isComplete":false}`.

Large bursts may take multiple checks. This uses the existing Hotjar
[Responses API](https://support.contentsquare.com/hc/en-us/articles/37271834923665-Responses-API-reference-for-surveys):
it has no date filter and offers no cursor lifetime or snapshot guarantee.
Response edits, deletions, records no longer available after an outage, and
records first exposed after their window closes are not reported.
