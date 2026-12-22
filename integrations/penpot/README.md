# Penpot

Manage Penpot teams, projects, files, pages, comments, libraries, and media imports. Read design data, save and restore file versions, and download native .penpot exports. Connect to the hosted service or a self-hosted instance using a personal access token.

## Events

Select a project you can read to enable `file_added` or `file_updated`. These
events report a file's ID, project ID, name, revision, and timestamps.
An authenticated [project file read](https://github.com/penpot/penpot/blob/main/backend/src/app/rpc/commands/files.clj)
runs every 15 minutes. It establishes a baseline without replaying older files
and supports projects of up to 250 files. See the [event contract](docs/SPEC.md#events).

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
