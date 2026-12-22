# Flutterwave API v3 capabilities

This integration retains 16 original tools and adds `get_virtual_account` and `get_bill_payment`. Current Flutterwave documentation continues to support v3; v4 is a separate optional migration, not a silent replacement.

| Workflow | Tools |
| --- | --- |
| Transactions and collection fees | list_transactions, verify_transaction, get_transaction_fee |
| Payouts and rates | create_transfer, list_transfers, get_transfer_rate |
| Recurring billing | manage_payment_plans, manage_subscriptions |
| Virtual accounts | create_virtual_account, get_virtual_account |
| Bills | list_bill_categories, pay_bill, get_bill_payment |
| Refunds and settlement | create_refund, list_refunds, list_settlements |
| Bank discovery and recipients | resolve_bank_account (banks/branches/resolution), manage_beneficiaries |

Only API v3 Secret Keys authenticate this surface. Select the matching sandbox or production mode. The preserved deprecated `oauth_v4` option fails locally with reconnection guidance; no access token is exchanged, placed in a redirect, or sent to v3.

Paginated tools expose returned page metadata without inventing totals. Transaction listing requires explicit date bounds at runtime. IDs must be positive safe integers. Exact lookup references and returned IDs are checked. Destination branch codes and provider-required international metadata can be supplied to transfers; requirements depend on the current destination provider.

Bills use the documented category-specific biller route and `customer_id` payload. The legacy `type` is descriptive; only one-time payment is supported. API envelope success establishes request/retrieval success, not completed delivery. Reusable payment-card credentials are omitted from outputs. Optional provider nulls and documented numeric amount strings are normalized without converting account numbers or references.

Bill readback exposes a string prepaid-utility redemption token from the documented `extra` field as optional `rechargeToken`. It is the purchased product's redemption code, distinct from authentication or reusable card credentials; absent or non-string `extra` values are omitted.

The current bill API supports Nigerian billers only. Its separate customer-validation API is recommended for cable and utilities but is not exposed by this surface; callers must supply the confirmed customer identifier. The provider does not require validation for airtime/data, or a validation token in the payment payload.

No charge collection, checkout generation, payout subaccount, dispute, BVN lookup or webhook registration is advertised by this package. No undocumented account-profile endpoint is fabricated. Private test scenarios use exact account binding from a controlled test transaction and refuse live keys. Financial histories and implicit payout beneficiaries can be retained; cancellation/expiry never implies refunds or data deletion.

## Payment events

Enable `payment_succeeded` in `payments` with an API v3 Secret Key and matching
environment. Every 15 minutes the
[transaction list](https://developer.flutterwave.com/api/transactions/get-all-transactions)
is searched for successful transactions created after activation. Overlapping
the last two days of creation times captures later success when the API
returns it within that period; success reported after the creation time
falls outside the overlap can be missed. Outages can delay polling; each
poll advances through up to one day of backlog, while still checking the
overlap. If Flutterwave changes the transaction or page total during a scan,
the poll fails without advancing and retries from the same checkpoint.
Exceeding 100 pages or 3,000 retained IDs also prevents the checkpoint from
advancing. Durable polling state is required. No webhook settings need to
change.

Delivery type: `payment.succeeded`; the delivery ID joins environment and the
exact transaction ID, serialized as a string. Amount is in the transaction's currency units.

```json
{"transactionId":"285959875","reference":"Links-616626414629","flutterwaveReference":"JohnDoe/FLW270177170","status":"successful","amount":100,"currency":"NGN","paymentType":"card","createdAt":"2020-07-06T19:17:04.000Z","environment":"production"}
```

Official references: [v3 authentication](https://developer.flutterwave.com/docs/authentication), [v4 authentication](https://developer.flutterwave.com/v4.0.0/docs/authentication), [API index](https://developer.flutterwave.com/llms.txt), [testing](https://developer.flutterwave.com/docs/testing), [bill payments](https://developer.flutterwave.com/docs/bill-payment), [virtual accounts](https://developer.flutterwave.com/docs/ngn-virtual-accounts).
