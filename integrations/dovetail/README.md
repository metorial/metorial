# Dovetail

Manage Dovetail research projects, data, notes, docs, contacts, and feedback channels. Read metadata, prepare downloadable content exports, import files, browse workspace folders, run full-text keyword searches, and generate AI summaries. Creating research data requires a project; document content and publishing cannot be patched through the metadata API.

Enable Research Data Created or Document Created to watch new entries in the connected workspace. Use a personal API token with Data — Read (`note:read`) or Docs — Read (`insight:read`), respectively. These events poll creation metadata about every 15 minutes; the first check starts tracking without replaying older records. See the [event setup and limits](docs/SPEC.md#creation-events).

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
