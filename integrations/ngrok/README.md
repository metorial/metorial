# <img src="logo.jpeg" height="20"> Ngrok

Manage ngrok cloud endpoints and traffic policies, reserved domains and TCP addresses, connected tunnels and agent sessions, IP policies, TLS certificates, SSH credentials and certificate authorities, API keys, authtokens, bot service accounts, vaults, secrets, and audit or traffic event delivery to supported cloud destinations.

Cloud endpoints are persistent resources. Public bindings expose an endpoint to the internet; internal bindings keep it within ngrok’s private network. Agents create tunnels separately. API keys authenticate management requests; agent authtokens cannot authenticate these API calls. New API keys and authtokens are returned only at creation, while event-destination credentials are redacted from configuration results.

## Events

Enable **Agent Session Started** with an ngrok API key that has `tunnel-sessions:read`. Every 15 minutes it checks for newly started sessions that are still online. Sessions that start and stop between checks may not be observed. See the [event specification](docs/SPEC.md#events).

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
