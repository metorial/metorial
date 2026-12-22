# <img src="logo.png" height="20"> Sympla

Read event, order, participant, and affiliate data from Sympla, and check participants in by ticket ID or ticket number. Discover current API event ID hashes, browse scheduled presentations with cursor pagination, and retrieve presentation details including dates and sectors. Existing event, order, participant, and affiliate tools retain their legacy numeric-ID API contracts. Event creation and editing are not exposed by the documented public API.

## Events

`order_updated` checks for new orders and status changes every 15 minutes, once per order and status. It covers the 100 published events with the latest start dates, starting no more than 90 days ago. Accounts with many orders are covered over several checks, so events can arrive later. The first check only sets a baseline.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
