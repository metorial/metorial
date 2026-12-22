# <img src="logo.png" height="20"> Sendfox

Manage SendFox contacts, list memberships, and email campaigns. Import contacts in batches, send or schedule campaigns, view campaign statistics and link clicks, and browse contacts within a list. Read account details, automations, and subscription forms.

Receive sent, delivered, delayed, bounced, complained, and failed updates for transactional emails, including sandbox messages. Set up one public HTTPS receiver using the native format in [Transactional → Webhooks](https://sendfox.com/developer/transactional.md#webhooks). Events include a stable delivery ID, message ID, and recipient; [see the event output and retry limits](docs/SPEC.md#transactional-email-events).

Use **Contact Created** to watch for new contacts without a webhook. The event includes contact and account IDs; [see polling access and limits](docs/SPEC.md#contact-created-events).

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
