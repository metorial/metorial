# <img src="logo.png" height="20"> Agility CMS

Manage and deliver structured content, pages, and media assets in a headless CMS. Fetch content items and lists, retrieve pages and sitemaps, and query content via GraphQL. Create, update, delete, publish, and unpublish content items and pages, including approval workflows. List, move, and delete media assets and organize folders. Define content models, inspect containers, users, locales, and content history, and sync content incrementally. Confirm the authenticated user and inspect queued write batches.

Content and page writes briefly wait for their batch to finish. If a write is still pending, it returns `success: false` and a `batchId`; use `get_batch_status` to check completion before retrying the write. Saving writes to staging; publishing is a separate operation.

## Triggers

Enable callbacks on a regional OAuth connection for the Agility CMS instance
you want to watch. Use an account that can manage webhooks and has Full
Control to recover the signing secret if a creation response is lost.
Fetch and preview API keys cannot register webhooks. Registration is
automatic, covers all locales in the configured instance, and does not
replay changes made before registration.

The triggers are `content_saved`, `content_published`, `content_removed`,
`approval_requested`, `content_approved`, and `content_declined`. All apply to
both items and pages. Agility reports unpublishing and deletion as `Deleted`;
the integration emits one removal trigger for either. For example, a publish
output can include `resourceType: "content"`, `resourceId: 39`,
`versionId: 300`, `languageCode: "en-us"`, and `referenceName: "posts"`.

Deliveries are signed and the event ID is stable across retries. The webhook
uses three fast retries; ordering and catch-up after those retries are not
guaranteed. See the [Agility webhook event reference](https://agilitycms.com/docs/developers/webhook-events-and-payloads).

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
