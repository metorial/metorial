# Datascope

Collect, manage, and integrate mobile form data for field operations. Retrieve and update form submissions with GPS location data, filtering by form, user, date, and location. Create and manage locations with addresses and coordinates. Manage custom metadata lists (products, equipment) referenced in forms, including bulk updates. Assign forms as tasks to specific users with scheduled dates, locations, and time windows. Retrieve task assignments and their completion details, discover answer statuses, change submission statuses, and update list metadata. Retrieve generated PDF and Excel reports and notifications.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>

## Triggers

**Form Submitted** polls every 15 minutes (Answers v5, Beta) for new submissions across all forms. The API key user needs export permission. Submissions created before the trigger was enabled, or synced more than 7 days after creation, are not reported.
