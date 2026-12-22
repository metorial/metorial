# <img src="logo.svg" height="20"> Proxiedmail

Create and manage proxy email aliases that forward incoming messages to real email addresses. List, update, and configure proxy emails with forwarding rules, webhook callbacks, and browsable settings. Browse and read received emails including subject, body, sender, and downloadable files. Set up webhook receivers to get notified on incoming emails and poll for webhook payloads.

## Events

Enable browsing for a proxy email before messages arrive, then select that alias
for `email_received`. The watch checks [received emails](https://docs.proxiedmail.com/docs/endpoints/receivedemailslinks/)
every 15 minutes and reports newly processed messages by received-email ID.
For example: `{"receivedEmailId":"81F8AD00-0000-0000-00003CC8","subject":"hihihi","attachmentsCount":0}`.
Use Get Received Email with that ID for the message body and files.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
