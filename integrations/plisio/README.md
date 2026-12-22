# <img src="logo.svg" height="20"> Plisio

Create and retrieve cryptocurrency invoices, send single or mass withdrawals, and inspect balances, exchange rates, transaction history, and fee plans. Identify the shop connected to your API key and create or list permanent deposit addresses when white-label processing is enabled. A Payment Status Updated trigger reports invoice status changes: set the Status URL in your Plisio API settings as shown during setup and enter your secret key. Invoices created with their own callback URL are not reported.

Amounts use the selected cryptocurrency's units, without conversion to atomic units. Withdrawal amounts remain decimal strings. Invoices retain their hosted payment URL and, in white-label mode, include the provider's extended details and a downloadable QR image when a valid PNG is returned.

Official API reference: [Plisio documentation](https://plisio.net/documentation).

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
