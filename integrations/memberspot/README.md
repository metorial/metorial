# <img src="logo.png" height="20"> Memberspot

Manage members, course access, and progress on the Memberspot e-learning platform. List, look up, and delete users. Grant, revoke, or delete course access for members (auto-creating members when granting access). Discover offers, courses, and exams, track paginated course progress, and fetch exam results. Identify the connected school and set or remove offer expiration dates. Control chapter-level access for fine-grained content delivery. Set and list custom user properties for personalization and segmentation. Generate single sign-on login tokens for passwordless user access.

Enable **Member Created**, **Exam Completed**, or **Course Progress Changed** on a school API-key connection. Select the exam or course to watch when applicable. The triggers check the [Memberspot REST API](https://api.memberspot.de/api/) every 15 minutes. Events include member and relevant course or exam IDs with timestamps, scores, or progress counts. See [the integration reference](docs/SPEC.md#triggers) for example output and polling limits.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
