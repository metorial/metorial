# <img src="logo.svg" height="20"> npm

Search npm packages, retrieve full or abbreviated metadata, inspect download statistics and security advisories, manage distribution tags and deprecation messages, manage access tokens and trusted publishers, and retrieve the authenticated user profile.

Public metadata, search, download counts, and security advisory checks can be used without authentication. Private packages and account operations require an npm token with suitable permissions. Token creation verifies an OTP; accounts without 2FA can omit it initially to trigger an email code, then retry with that code. Trusted-publisher operations require an account with 2FA and an OTP.

## Package release events

Enable Package Version Published and enter the exact package name, for
example `tiny-tarball` or `@scope/package`. Public packages need no token;
private packages require registry read access. After the first poll, new
versions appear with a package name, version and publication time (for example
`tiny-tarball@1.0.0`). See [delivery limits](docs/SPEC.md#package-release-events).

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
