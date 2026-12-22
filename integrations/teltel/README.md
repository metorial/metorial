# <img src="logo.png" height="20"> Teltel

Initiate Click2Call voice calls, send single or bulk SMS messages, inspect message history, verify phone numbers, and manage auto dialer campaigns and contacts. Discover users and their caller ID groups, check account balance, and monitor live campaign statistics.

SMS sending requires a sender ID. Campaign creation requires a name, campaign type, and caller ID phone numbers; additional provider settings can be supplied in `settings`. Legacy campaign fields `callflowId`, `callerIdGroupId`, and `status`, plus contact `name`, remain available, but their write behavior is not specified by the current public API documentation.

API documentation: [TelTel OpenAPI](https://apidoc.teltel.io/).

## Triggers

Triggers: sms_received and call_completed. No setup needed. The integration checks every 15 minutes. Calls that started more than 6 hours before they ended can be missed.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
