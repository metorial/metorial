# <img src="logo.png" height="20"> Formsite

Retrieve form definitions, field structures, and submission results from Formsite online forms and surveys. List all forms and their status, get item/field definitions for labeling, and search, filter, sort, and paginate through form submission data. Retrieve a known submission by its result ID with selected choice details. Manage webhooks for real-time notifications when results are completed. Read-only access to form data — cannot create, edit, or delete submissions.

## Events

With a Professional account, enable `result_completed` using your token,
server, and account directory. Forms are discovered automatically and emit
results with the form directory, result ID, and answers. See the [event
specification](docs/SPEC.md#events) for an example and delivery limits.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
