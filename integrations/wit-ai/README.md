# Wit.ai

Analyze text for intents, entities, and traits, detect languages, and synthesize downloadable speech with Wit.ai. Manage apps, model version tags, entities, intents, traits, and annotated training utterances, and export app configurations.

## App training events

Connect your app's Server Access Token and enable `app_training_completed`.
The app is discovered automatically. The event returns its ID, name, and latest
training completion time, for example `{"appId":"2802177596527671","name":"alarm-clock","trainedAt":"2018-07-30T01:18:34.000Z"}`.
The [Wit.ai app endpoint](https://wit.ai/docs/http/20240304/#get-information-for-a-specific-app)
provides a latest-state snapshot; see the [polling limits](docs/SPEC.md#app-training-events).

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
