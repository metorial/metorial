# Codemagic

Manage CI/CD pipelines for mobile applications. Add and list applications, trigger and cancel builds, retrieve build status, and download build artifacts. Manage build caches, discover application variable groups, and add environment variables and secrets. Retrieve the authenticated user and resource permissions. Supports Flutter, React Native, native iOS/Android, Unity, and other mobile frameworks. Configure builds with custom environment variables, software version overrides, labels, and machine types.

Select a team or personal account to receive Build Started and Build Completed. These events poll the [Codemagic Builds API](https://docs.codemagic.io/rest-api/builds/) every 15 minutes. A typical result has `phase: "completed"`, `status: "finished"`, `buildId`, and `appId`. A build is reported at most once per phase within the retained observation window.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
