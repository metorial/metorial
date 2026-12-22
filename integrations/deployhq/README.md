# DeployHQ

Manage DeployHQ projects, servers, config files, and SSH commands. Discover available deployment zones and your authenticated user profile. Queue, preview, or schedule deployments; inspect paginated deployment history; retry, roll back, or abort a deployment; and cancel deployment schedules. Update project notifications, server connection settings, and deployment commands.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>

## Triggers

**Deployment Finished** polls every 15 minutes for deployments that completed or failed. Accounts with more than 30 projects are checked in rotating batches, so events can take several polls to appear. Each check reads the 50 latest deployments of a project.
