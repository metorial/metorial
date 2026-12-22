# <img src="https://provider-logos.metorial-cdn.com/hotjar.png" height="20"> Hotjar

Export survey response data and manage user data for privacy compliance. List surveys for a site, retrieve survey responses, perform user lookups by email or user ID, and submit deletion requests for GDPR compliance.

## Tools

### Get Survey Responses

Retrieve responses for a specific Hotjar survey. Returns response data including answers, user metadata, device information, and sentiment analysis. Responses are sorted by creation date (newest first). Supports pagination for surveys with many responses.

### List Surveys

List surveys for a Hotjar site. Returns survey metadata including name, type, status, and optionally the survey questions. Supports pagination for sites with many surveys.

### User Lookup & Deletion

Look up or delete a user's data in Hotjar for GDPR and privacy compliance. Searches by email address and/or site-specific user IDs. Can either generate a data report (sent via email) or immediately delete all matching data.

## Events

Enable **Survey Response Created** with API credentials that can read survey
responses (Ask Scale). Select the site ID from the Surveys page and the survey
ID from List Surveys. It checks every 15 minutes, starts without historical
responses, and reports each new response once by site, survey, and response ID.
Example: `{"siteId":"123456","surveyId":"survey_f5937a53-674a-43d1-b4b7-ada420568ebf","responseId":"response_f8ccb724-8110-48d0-8715-2138be7a9c06","createdAt":"2023-02-23T11:39:51.473Z","isComplete":false}`.

Allow at least 15 additional minutes for responses to become queryable. Responses
deleted or first exposed after their window closes can be missed; completion
updates are not emitted. See the [Responses API reference](https://support.contentsquare.com/hc/en-us/articles/37271834923665-Responses-API-reference-for-surveys).

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
