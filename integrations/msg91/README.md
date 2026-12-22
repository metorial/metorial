# <img src="logo.svg" height="20"> Msg 91

Send and manage multi-channel communications across SMS, Email, WhatsApp, Voice, and RCS. Generate, send, resend, and verify OTPs. Create and manage message templates with variable substitution. Launch multi-channel campaigns with scheduling, retry logic, and segment-based targeting. Manage contacts, phonebook fields, segments, and user events. Send WhatsApp interactive messages with buttons, lists, and product catalogs. Execute voice calls including text-to-speech, IVR flows, and click-to-call sessions. Send rich RCS messages with cards, carousels, suggested replies, and actions. Validate email addresses, verify domains, and track delivery reports. Manage subaccounts and retrieve messaging logs and analytics.

## Events

**SMS Delivery Reported** receives final per-recipient SMS reports. Use
[MSG91 Webhook (New)](https://msg91.com/help/webhook-new/how-to-receive-sms-delivery-reports-via-webhook-new)
with **On Report Received** and follow the setup instructions to configure a
dedicated secret. The event includes the request ID, recipient, and status
code. Pending statuses are not delivered.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
