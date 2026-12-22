# <img src="logo.jpg" height="20"> Brevo

Send transactional and marketing emails, SMS, and WhatsApp messages. Manage contacts, lists, segments, and subscriptions. Create and schedule marketing campaigns across email, SMS, and WhatsApp channels. Track sales pipelines with deals, companies, tasks, and notes via the CRM. Integrate eCommerce data for order tracking, product management, and revenue attribution. Configure live chat conversations, send and receive agent messages, and manage chat widgets. Set up loyalty programs with member enrollment, point credits/debits, rewards, and tier management. Track custom user events for segmentation and automation triggers. Manage senders, domains, DNS authentication, webhooks, and account settings.

## Events

Enable **Transactional Email Delivered** or **Transactional Email Hard Bounced** on a Brevo connection that can read the organization and manage transactional webhooks. Setup is automatic and applies to new transactional email activity for the connected organization.

Events include the organization ID, message ID, time, and any recipient or reason Brevo supplies. Retries reuse the same event ID. See [Brevo's payloads](https://developers.brevo.com/docs/transactional-webhooks) and the [output and delivery details](docs/SPEC.md#transactional-email-events).

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
