# <img src="https://provider-logos.metorial-cdn.com/fly-io.png" height="20"> Fly Io

Provision and manage applications, virtual machines (Machines), persistent storage volumes, app secrets, certificates, and networking on the Fly.io cloud platform. Create and deploy containerized workloads to specific geographic regions using fast-launching Firecracker microVMs. Control Machine lifecycle operations, inspect events, processes, versions, memory, and org-wide inventory, manage app IP assignments, configure SSL/TLS certificates for custom domains, and generate OIDC tokens for external service authentication.

## Tools

### Control Machine

Start, stop, restart, or suspend a Fly Machine. Also supports cordoning (disabling request routing) and uncordoning (re-enabling request routing).

### Create App

Create a new Fly App in an organization. Apps serve as named collections that group Machines, volumes, networking, and secrets. Optionally isolate the app on its own private network.

### Assign IP Address

Assign a new IP address to a Fly App.

### Create Machine

Create a new Fly Machine from a container image in a specific region. Configure CPU, memory, GPU resources, networking services, environment variables, volume mounts, and more.

### Create Volume

Create a new persistent storage volume for a Fly App. Volumes provide local persistent storage that can be attached to one Machine at a time. Optionally restore from a snapshot.

### Delete App

Delete a Fly App and all its associated resources. Use force to stop all running Machines before deletion.

### Delete IP Assignment

Remove an IP assignment from a Fly App.

### Delete Machine

Permanently destroy a Fly Machine. Use force to stop a running machine before deletion. This action cannot be undone.

### Get App

Retrieve details for a specific Fly App including its status and organization. Use this to check an app's current state before performing operations on it.

### Get Machine

Retrieve full details of a specific Fly Machine including its configuration, state, events, and image reference.

### Get Machine Memory

Get the current memory limit and available capacity for a Fly Machine.

### List IP Assignments

List public IP assignments for a Fly App, including shared status, region, and service name.

### List Apps

List all Fly Apps in an organization. Returns app names, machine counts, volume counts, and network configuration for each app.

### List Machine Events

List recent events for a Fly Machine.

### List Machine Processes

List processes currently running on a Fly Machine.

### List Machine Versions

List historical configuration versions for a Fly Machine.

### List Machines

List all Fly Machines in an app. Optionally filter by region or metadata. Returns machine IDs, states, regions, and configuration details.

### List Organization Machines

List Fly Machines across an organization with filters and pagination.

### List Organization Volumes

List Fly Volumes across an organization with filters and pagination.

### List Regions

List Fly.io platform regions and the nearest region for the current API caller.

### List Volumes

List all persistent storage volumes for a Fly App. Returns volume IDs, sizes, states, regions, and attachment information.

### Manage Certificates

List, request, check, or delete SSL/TLS certificates for custom domains on a Fly App. Supports both automatic ACME (Let

### Manage Machine Lease

Acquire, check, or release an exclusive modification lease on a Fly Machine. Leases prevent concurrent updates to the same machine. Use "acquire" before updating, and "release" when done.

### Manage Machine Metadata

Get, set, or delete metadata key-value pairs on a Fly Machine. Metadata can be used for tagging, filtering, and internal routing purposes.

### Manage Secrets

List, set, or delete app-level secrets. Secrets are encrypted at rest and exposed as environment variables to Machines at boot time. Setting secrets does not immediately affect running Machines; they pick up changes on next launch.

### Manage Volume

Get details, update settings, extend size, or delete a Fly Volume. Also supports listing and creating snapshots for a volume.

### Request OIDC Token

Request an OpenID Connect (OIDC) JWT token for a Machine. This enables Fly Machines to authenticate with external third-party services that accept OIDC tokens.

### Update Machine

Update a Fly Machine's configuration. Requires the full config object (partial updates are not supported). The machine's region and name are immutable.

### Wait for Machine State

Block until a Fly Machine reaches a specific state. Useful for orchestrating machine lifecycle operations where you need to wait for a transition to complete.

## Events

Enable **Fly Machine Started** or **Fly Machine Exited** for an app and Machine ID. Use a token that can read the Machine and the public Machines API endpoint, `https://api.machines.dev`.

Example: `{"appName":"example-app","machineId":"3d8d344b17d089","eventId":"01ARZ3NDEKTSV4RRFFQ69G5FAV","status":"started","source":"flyd","timestamp":1698719726615}`

The first check does not replay history. Checks run every 15 minutes and deduplicate by app, Machine, and Fly event ULID. At most [50 recent Machine events](https://docs.fly.io/api/machines/machines/list-events) are available per check; busy Machines or outages can leave gaps.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
