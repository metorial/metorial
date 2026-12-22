# <img src="logo.png" height="20"> Ayrshare

Publish, schedule, and manage social media posts across 13 networks through Ayrshare. Check publication history, retry failed posts, retrieve post and account analytics, manage comments, send and retrieve direct messages, read reviews, upload media, generate hashtags, and validate post content. Manage user profiles and RSS feed subscriptions, and discover the current profile and its linked social accounts.

X operations require an X Developer App API key and secret in the connection. Messaging and profile management depend on the account's Ayrshare plan and enabled features. RSS auto-posting to X ended on March 31, 2026.

## Triggers

The **Scheduled Post Processed**, **Message Received** and **Comment Received** triggers use signed webhooks that are created and removed automatically. Ayrshare allows one webhook per event type and one signing secret per profile, so setup stops if existing webhooks would be affected. Messages (and Facebook comments) require the Messaging Add-On.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
