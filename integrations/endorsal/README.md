# <img src="logo.png" height="20"> Endorsal

Manage contacts and customer testimonials in Endorsal. Search contacts by customer details or custom attributes, find testimonials by rating or reviewer, and discover tags for grouped reviews. Browse AutoRequest campaigns and widget configurations, and generate pre-filled SuperLinks.

API keys are specific to an Endorsal property. The list tools apply `limit` and `page` locally because the documented API returns a complete list. The current public API reference does not document the existing SuperLink endpoint; its existing behavior is retained.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>

## Triggers

**Testimonial Received** checks the property for new testimonials every 15 minutes. The first check only records what already exists. Up to 20,000 testimonials are supported.
