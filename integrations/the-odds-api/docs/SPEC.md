# The Odds API specification

The integration exposes the provider’s V4 read APIs. Configure an API key;
requests send it as the `apiKey` query parameter. No resource IDs are required
at connection setup. The public API has no current-user endpoint or webhooks.

## Workflows

- Discover sport keys with `list_sports`.
- Discover events with `get_events`; retrieve sport-wide featured odds with
  `get_odds`, or event-specific extended markets with `get_event_markets` and
  `get_event_odds`.
- Retrieve results with `get_scores` and reference teams or individual-sport
  players with `get_participants`.
- On a paid plan, discover snapshots with `get_historical_events` and retrieve
  featured odds with `get_historical_odds`. Use
  `get_historical_event_markets` followed by `get_historical_event_odds` for
  event-specific historical markets.

All timestamps use the default ISO format. Historical results expose snapshot
navigation timestamps. Player-prop selections retain the player description.
Event-specific odds provide update timestamps at market level; bookmaker-level
`lastUpdate` is optional for that response. Sport-wide odds retain the existing
bookmaker timestamp field. Optional output metadata is returned only when the
provider supplies it. No tools generate or download files.

## Events

Enable `game_completed` and choose one `sportKey` from List Sports that has
[Scores & Results coverage](https://the-odds-api.com/sports-odds-data/sports-apis.html).
The `game_results` source uses the existing API key and reads
[`GET /v4/sports/{sport}/scores`](https://the-odds-api.com/liveapi/guides/v4/#get-scores)
with `daysFrom=3` every four hours. It emits `game.completed` when a game is
first seen with `completed: true` after the initial baseline.

Example output: `{"eventId":"572d984e132eddaac3da93e5db332e7e","sportKey":"basketball_nba","sportTitle":"NBA","commenceTime":"2022-02-06T03:10:38Z","completed":true,"homeTeam":"Sacramento Kings","awayTeam":"Oklahoma City Thunder","scores":[{"name":"Sacramento Kings","score":"113"},{"name":"Oklahoma City Thunder","score":"103"}],"scoreUpdatedAt":"2022-02-06T05:18:19Z"}`.

The sport key and provider game ID form the event ID. The first successful
read records recent completions without publishing them. Subsequent reads
deduplicate repeated results and score corrections; `scoreUpdatedAt` is the
provider's score update time, not necessarily the completion time. Games
absent from the three-day response window cannot be recovered. Each poll
costs two credits, or about 12 credits per day per sport before retries or
other usage. Polling was not verified against a live provider or callback environment.

## Provider references

- [V4 endpoints and response examples](https://the-odds-api.com/liveapi/guides/v4/)
- [API errors](https://the-odds-api.com/liveapi/guides/v4/api-error-codes.html)
- [Rotation numbers](https://the-odds-api.com/releases/rotation-numbers.html)
