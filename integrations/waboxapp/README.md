# <img src="logo.png" height="20"> Waboxapp

Submit WhatsApp text, images, links, and files through a linked WhatsApp account. Include a unique message tracking ID and check the linked account's device information. Waboxapp accepting a message does not confirm delivery or reading; delivery acknowledgements are available through the provider's separately configured webhooks.

## Events

The `message_received` trigger reports messages received by the linked account. Set the account web hook URL in the Waboxapp dashboard as described during setup; an account has one URL. Run the setup again if you replace the API token. Media links expire after 15 days.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
