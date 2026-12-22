# <img src="logo.png" height="20"> DataRobot

Manage projects, start Autopilot, inspect trained models and feature impact, and manage datasets in the AI Catalog. Register and deploy model packages, run serverless or batch predictions, and inspect deployment health, accuracy, and drift. Discover prediction infrastructure and download persisted datasets, scored CSV files, and custom-task model artifacts.

Connect with a DataRobot API key and your instance's HTTPS URL. The integration supports regional SaaS and self-managed instances. Available operations depend on your account permissions and enabled DataRobot features.

See [the tool specification](docs/SPEC.md) for supported workflows and official API references.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>

## Triggers

**Batch Prediction Finished** polls every 15 minutes for batch prediction jobs that completed, failed, or were aborted. It covers jobs created in the last 7 days, up to 2,000 per poll. Jobs that finish more than 7 days after creation are not reported.
