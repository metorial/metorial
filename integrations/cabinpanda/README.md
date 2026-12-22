# <img src="logo.png" height="20"> Cabinpanda

Create, manage, and retrieve online forms and their submissions. List and delete form integrations, retrieve user profiles, and manage team members. Supports standard, conversational, pop-up, and scheduling form types with 30+ field types for data collection.

## Events

Enable **Form Submission Created** with a token that can read the form. Select its numeric ID (`raw.id` from `list_forms`). The event [checks for submissions](https://api.cabinpanda.com/docs/docs/8-form-submissions) every 15 minutes and reports the form ID, submission identifiers, and timestamp without including answers.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
