# <img src="logo.jpeg" height="20"> Payhip

Manage coupons and software license keys for a Payhip e-commerce store. Create, list, and retrieve discount coupons with configurable options like percentage or fixed-amount discounts, usage limits, and date ranges. Verify, enable, disable, and track usage of software license keys tied to digital products.

Coupon tools use your account API key. License tools also require the matching product secret key. See the [integration specification](docs/SPEC.md) for pagination, output fields, and API limits, and the [official Payhip reference](https://payhip.com/api-reference) for provider details.

## Triggers

Sale triggers (paid, refunded) and subscription triggers (started, canceled) use a webhook endpoint you add under Settings > Developer. Enter the account API key during setup. Paste the full receive URL from setup unchanged: deliveries are accepted only with the private token in it. Payhip's own signature is a fixed hash of the API key and does not sign the body, so keep that URL private. Payhip retries failed deliveries for up to three hours.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
