# <img src="logo.jpeg" height="20"> Baserow

Read, filter, create, update, delete, and reorder rows in Baserow. Discover workspaces, databases, tables, fields, and views; manage tables, fields, and views with a JWT connection. Upload files from public URLs and use the returned stored file name in row file fields.

Database Tokens support row operations, field discovery, file upload, and discovery of their accessible tables. JWT connections also support structural operations and current-user verification. Configure the Cloud or self-hosted instance URL in the authentication setup. JWT connections refresh their access tokens automatically; accounts requiring two-factor authentication cannot use the email/password connection.

## Triggers

Row Created, Row Updated and Row Deleted use webhooks registered automatically for each table. This requires the JWT (email and password) connection; database tokens cannot manage webhooks. Deliveries are verified with a secret header, and webhooks are removed when events are turned off.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
