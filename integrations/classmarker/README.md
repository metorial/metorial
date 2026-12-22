# ClassMarker

Discover exam assignments, retrieve recent scores, manage question-bank content and categories, and add or remove exam access codes. Validate question and category changes before saving, and download certificate PDFs supplied with results.

Connect with an API key and secret from **My Account > Webhooks / API Keys**. Keys only expose their authorized groups and links. Use `list_groups_and_links` to discover assignment and access-list IDs, and `list_categories` to discover category IDs.

See the [API specification](docs/SPEC.md) and [official API reference](https://www.classmarker.com/online-testing/docs/api/).

## Triggers

Exam result triggers for group and link assignments use a ClassMarker webhook you create under My Account > Webhooks / API Keys. Enter its secret phrase during setup, then set the callback URL with Verify on Save and select the webhook on each assignment.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
