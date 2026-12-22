# Follow up Boss

Manage and search real estate CRM contacts, record lead events, track deals and pipelines, create follow-up tasks and appointments, add contact notes, and enroll contacts in action plans. Log phone calls and externally sent or received text messages. The text-message API records activity only and does not send SMS. Discover account users and retrieve the currently authenticated user's identity with `who_am_i`. Contact creation checks for an existing email or phone and returns a matching contact unchanged; use `send_event` for lead routing and automations.

## Events

Connect using the account owner's API key and a registered X-System and X-System-Key, then enable **People Events**. The integration subscribes to person creation, updates, deletion, tag additions, and stage changes automatically. See [webhook setup and delivery limits](docs/SPEC.md#events).

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
