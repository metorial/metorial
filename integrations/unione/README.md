# <img src="logo.svg" height="20"> Unione

Send transactional and marketing emails to up to 500 recipients per request with HTML, plaintext, and AMP support. Create and manage reusable email templates with substitution/merge tag engines (simple, velocity, liquid). Validate email addresses in real-time for correctness and deliverability. Manage suppression lists to control blocked recipients by cause (unsubscribed, bounced, complained). Register and verify sender domains with DNS records (DKIM, SPF). Register and confirm email addresses for sandbox-domain sending. Export historical event data as downloadable CSV files filtered by status, recipient, sender, or campaign. Manage tags for categorizing and analyzing email delivery statistics. Create and manage isolated projects with separate API keys, domains, and sending limits. Schedule emails up to 24 hours in advance and handle subscription management with re-subscribe flows.

## Triggers

Triggers: email_status_changed. The webhook is set up manually: finish the setup, then create the webhook with the `webhook/set` command it shows, using the API key you connect. Delete it with `webhook/delete`; disconnecting does not remove it.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
