# <img src="logo.png" height="20"> Passcreator

Create, manage, and distribute digital wallet passes (loyalty cards, coupons, event tickets, boarding passes, membership cards) for Apple Wallet and Google Wallet. Design and manage pass templates with custom fields, colors, images, and barcodes. Create personalized passes with custom data, barcode values, expiration dates, and stored values like loyalty points or gift card balances. Void passes to mark them as invalid. Send passes via email or SMS, and generate unique download page URLs. Bundle multiple passes for single downloads. Validate passes through scan configurations and the companion scanning app. Attach location-based notifications with geographic coordinates. Perform bulk updates using segments and a flexible query language. Search passes with partial and fuzzy matching. Retrieve detailed pass statistics including creation timelines and OS breakdowns.


Discover exact personalization field keys, continue paginated pass and scan listings, track asynchronous bulk updates, and list or cancel scheduled template notifications. Pass creation and retrieval provide a downloadable Apple Wallet pass when the provider returns a direct file URL.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>

## Events

Triggers for pass created, pass voided, pass added to wallet, pass removed from wallet and pass scanned. Signed webhooks are subscribed and removed automatically for all templates. Passcreator does not include the event name in the signed data.
