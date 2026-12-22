# Brilliant Directories

Manage members, leads, reviews, posts, photo albums, widgets, post types, member transactions, credits, and email unsubscribe records. Verify member credentials, inspect the connected website and API key, discover writable fields, and list core directory records with filters and cursor pagination.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>

## Events

`lead_created` and `member_created` poll the leads and members lists every 15 minutes, newest ID first. The first poll only records the latest ID. No setup is needed beyond the connection. Edits to existing records do not emit events. Large bursts are read over several polls.
