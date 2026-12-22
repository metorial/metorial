# <img src="logo.svg" height="20"> Hookdeck

Manage webhook and asynchronous event infrastructure. Create and configure sources (inbound endpoints), destinations (outbound targets), and connections (routing rules) to receive, transform, filter, and deliver HTTP events. Publish outbound webhooks via the Publish API. Apply JavaScript transformations to modify event payloads in transit. Filter events based on headers, body, query, or path using conditional operators. Configure automatic retries with customizable intervals and attempt limits. Monitor event delivery with detailed logs of requests, events, and attempts. Track and manage issues for delivery failures, transformation errors, and backpressure. Query metrics on event delivery, queue depth, and transformation performance. Store and replay requests using bookmarks. Configure webhook notifications for issue and event delivery status changes.

## Events

Enable **Gateway Event Created** using an Event Gateway project API key with
event read access. It only reports new events after activation, checks every
15 minutes, and uses `projectId:eventId` to deduplicate retries. Example output
fields: `{"eventId":"evt_EKbUbpGzNMIdfqnXzA","status":"SUCCESSFUL"}`.
The trigger does not change project notifications or include request bodies.
It uses Hookdeck API version `2026-09-01` independently of the connection's
tool API version. Existing triggers upgrade automatically.
See [full output and limits](docs/SPEC.md#events) and
[Hookdeck's event reference](https://hookdeck.com/docs/api#retrieve-events).

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
