# Rafflys integration

Retrieve account and promotion lead information from Rafflys (AppSorteos).

## Connection

Connect with the Rafflys API key from your account settings. Requests use the
`X-API-KEY` header against `https://app-sorteos.com/api/v2`. The connection
profile uses the same `/users/me` request and validation as Get Current User.
No additional configuration, OAuth scopes, or token refresh is required.

## Tools

| Tool key | Behavior |
| --- | --- |
| `get_current_user` | Read `/users/me`, returning the account ID, available name/email, and unchanged raw profile. |
| `list_promotions` | Read `/promotions`, returning promotion IDs and names. |
| `get_promotion_leads` | Read `/promotions/{promotionId}/leads`, returning lead IDs, available contact/timestamp fields, and unchanged additional fields. Call `list_promotions` to discover promotion IDs. |

All tools are read-only. IDs from numeric API responses remain strings in the
existing public outputs. The existing direct-array and `data`-array response
forms are retained. Required IDs and promotion names must exist; malformed
responses produce a clear service error. Optional strings remain omitted when
absent. No synthetic IDs, names, timestamps, or collections are returned.

The existing lead mapping reads the `created` timestamp and the `email`,
`firstName`, `lastName`, `fullName`, and `phone` contact fields. Other fields,
including differently named provider fields, remain in `additionalFields`.
This integration exposes no campaign creation, winner selection, certificate
generation, or file export.

## Promotion lead events

Enable `lead_created` in the `promotion_leads` group and select a promotion
that [collects leads](https://app-sorteos.com/en/blog/how-to-create-an-online-prize-wheel).
The watch uses the connected API key and the same promotion leads endpoint as
Get Promotion Leads. Every 15 minutes it checks the returned rows; the first
successful read records existing leads without reporting them.

The `lead.created` event includes `promotionId`, `leadId`, available
`createdAt` and contact fields, and available custom data in `additionalFields`.
For example:
`{"promotionId":"spring-wheel","leadId":"42","createdAt":"2025-03-01T10:00:00Z","email":"participant@example.com"}`.
The event ID is scoped to the promotion and lead, so edits to a seen lead
are not reported as creations.

The watch requires saved polling state and keeps the newest 1,000 lead
identities. At capacity, older or undated rows outside that boundary may
be missed. Rafflys does not publish pagination or retention guarantees for
this endpoint; leads absent from the returned list cannot be observed. The
official [Zapier guide](https://app-sorteos.com/en/blog/zapier-integrations)
describes a new-lead integration but does not publish a direct webhook
registration or verification contract.

## Documentation and limits

The official [promotion dashboard guide](https://hc.app-sorteos.com/help/a/accediendo-a-tu-dashboard-mis-promociones)
and [lead guide](https://hc.app-sorteos.com/help/a/mis-leads-registros-de-tus-promociones)
describe the promotion and lead product model. The official
[Zapier integration guide](https://app-sorteos.com/es/blog/integraciones-zapier)
describes forwarding newly collected leads to other apps. These articles do not
publish the API endpoint schemas or pagination contract.

The existing three endpoint paths and API-key header are retained for
compatibility. Detailed endpoint authentication, field names, optional/null
behavior, and pagination could not be independently confirmed against a public
official API reference during this refresh. No additional endpoints or guessed
pagination parameters were added. Provider runtime behavior requires separate
credentialed verification.
