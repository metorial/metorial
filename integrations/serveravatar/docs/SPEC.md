# ServerAvatar Integration Specification

The integration uses an API access key with bearer authorization against `https://api.serveravatar.com`. API access must be enabled in the ServerAvatar account. Most resources belong to an organization; `organizationId` can be provided per invocation or through the optional default configuration.

## Tools

- Organizations: list organizations and retrieve a selected organization.
- Provisioning: list connected cloud providers and available regions/sizes; create cloud servers.
- Servers: list or retrieve servers, inspect usage/services/logs/summary, restart or destroy servers, update general/security settings, and control services.
- Applications: list or retrieve applications, create applications with custom/one-click/Git installation settings, delete applications, inspect application logs and SFTP credentials.
- Security and data: manage domains, SSL certificates, databases, firewall rules, cron jobs, and system users; list backups.
- Configuration discovery: list timezone identifiers and display labels.

## Request Contracts

Application creation sends new-user credentials as a nested JSON `systemUserInfo` object. Required domain and system-user fields depend on `tempDomain` and `systemUser`. Framework-specific options remain available through `frameworkSettings`, and explicitly named inputs take precedence.

Cloud server creation preserves provider-specific fields. Hetzner `sizeSlug` is accepted as a string in tool input and sent as a numeric server type ID. Lightsail needs `availabilityZone`, Linode needs `linodeRootPassword`, and a custom SSH key needs `publicKey`.

Cron creation uses `schedule` for preset schedules. `customScheduling` accepts a five-field cron expression in standard minute/hour/day-of-month/month/day-of-week order and sends `schedule: custom` plus the provider's separate scheduling fields.

System-user listing accepts both the documented paginated `systemUsers.data` response and existing unpaginated response shapes. API and validation failures provide actionable error messages.

## Events

Enable **Server Health Changed** (`server_health_changed` in `server_health`)
with an API access key that can list connected servers. The trigger checks
the default organization, or discovers all [accessible organizations](https://serveravatar.com/api-docs/endpoint/organization/)
if none is configured. It compares `health_status` from the [connected server list](https://serveravatar.com/api-docs/endpoint/server/)
every 15 minutes; the first observation establishes a baseline. No
notification channel is needed, and the event is not a measure of uptime.

Each check reads up to 30 server pages. Large fleets take multiple checks;
each organization's baseline changes only after all of its pages have been
read. If the page boundary changes between checks, that organization is
scanned again. Changes that happen and reverse between checks of a server
are not observed. New or newly visible servers establish a baseline; missing
records are not treated as server deletions. The event identity combines the
server, organization, previous observation time, and two reported health
values.

Example output: `{"organizationId":5,"serverId":14,"serverName":"alex-server","previousHealth":"Good","health":"Poor","healthMessage":"Health checks failed","observedAt":"2026-12-21T12:15:00Z"}`.

## Documentation

- [API introduction and authentication](https://serveravatar.com/api-docs/)
- [Organization list](https://serveravatar.com/api-docs/endpoint/organization/)
- [Organization details](https://serveravatar.com/api-docs/endpoint/organization/show.html)
- [Server creation](https://serveravatar.com/api-docs/endpoint/server/create.html)
- [Server general/security settings](https://serveravatar.com/api-docs/endpoint/server/update.html)
- [Application creation and timezone discovery](https://serveravatar.com/api-docs/endpoint/application/create.html)
- [Cron creation](https://serveravatar.com/api-docs/endpoint/cronjob/create.html)
- [Database creation](https://serveravatar.com/api-docs/endpoint/database/create.html)
- [Application-user list](https://serveravatar.com/api-docs/endpoint/application-user/)
- [Server services](https://serveravatar.com/api-docs/endpoint/server/services.html)
