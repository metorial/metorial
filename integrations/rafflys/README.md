# <img src="logo.png" height="20"> Rafflys

Retrieve your Rafflys account profile, list promotions, and read the leads collected by a promotion, including available contact details and custom form fields.

## Events

Select a promotion that [collects leads](https://app-sorteos.com/en/blog/how-to-create-an-online-prize-wheel)
to watch for `lead_created`. The watch checks for new lead IDs every 15 minutes
and does not replay leads visible on the first read. Events include the
promotion ID, lead ID, and available lead details, for example
`{"promotionId":"spring-wheel","leadId":"42","email":"participant@example.com"}`.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
