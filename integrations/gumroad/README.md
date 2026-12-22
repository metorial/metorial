# <img src="logo.svg" height="20"> Gumroad

Manage digital and physical product sales on Gumroad. View and update product metadata, create and manage variant categories and options, and configure discount offer codes. Retrieve and filter sales data by date range for reporting. Manage subscribers and subscription lifecycles for recurring products. Refund sales, revoke or restore buyer access, and track payouts. Verify, enable, disable, and decrement license keys for purchase validation. Draft, schedule, and send audience emails to customers and followers. Read product reviews and access authenticated user profile information.

## Events

Enable **Sale Created** with a Gumroad OAuth connection or personal access token that can view sales. It checks [the seller’s successful sales](https://gumroad.com/api#sales) every 15 minutes without backfilling existing sales. Refunds, disputes and later status changes do not emit events.

Example: `{"saleId":"B28UKN-dvxYabdavG97Y-Q==","sellerId":"seller-id","productId":"product-id","productName":"Pencil Icon PSD","priceCents":1000,"currency":"usd","createdAt":"2021-01-05T19:38:56Z"}`. Retries reuse the seller-and-sale event ID. Backlogs can take multiple checks, and late-indexed or no-longer-listed sales may be missed. See [the specification](docs/SPEC.md#events).

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
