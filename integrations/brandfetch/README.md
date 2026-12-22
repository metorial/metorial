# <img src="logo.png" height="20"> Brandfetch

Retrieve company brand assets and firmographic data by domain, website URL, email address, Brand ID, ticker, ISIN, or cryptocurrency symbol. Search brands by name, resolve transaction descriptors to merchant brands, and create logo URLs for direct embedding. Retrieve brand context covering positioning, products, audiences, voice, visual style, and competitors. Verify the connected credential and inspect API credit usage.

An API key authenticates the Brand API, Brand Context API, Transaction API, and Viewer API. An optional Client ID authenticates Brand Search and Logo URLs. Logo URLs are for direct embedding; the provider requires hotlinking and restricts programmatic image downloads.

See [the API specification](docs/SPEC.md) for capabilities, response compatibility notes, and official documentation.

## Brand events

Connect an API key on an active paid plan, enable callbacks, and choose a Brand
ID from Get Brand or Search Brands. The integration registers a webhook and
subscribes it automatically. Choose claimed, deleted, updated, rebranded,
company data updated, or verified events. A Brand Updated notification includes
the brand ID and domain (for example `idL0iThUh6` and `brandfetch.com`), the
event time, and the brand snapshot. Retries reuse the same message ID.

Brandfetch charges a credit per brand at creation and at monthly renewal
(`brandfetch.com` is exempt). See the [event reference](https://docs.brandfetch.com/delivery-methods/webhooks/event-types)
and [plan and delivery limits](https://docs.brandfetch.com/delivery-methods/webhooks/overview).

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
