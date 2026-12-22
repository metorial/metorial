# <img src="logo.png" height="20"> Beaconcha.in

Query Ethereum consensus and execution data on mainnet or Hoodi. Inspect network state, epochs, blocks, slots, validator performance, rewards, balances, duties, and staking queue estimates. Manage validators in existing dashboards, compare staking entities, retrieve gas fee recommendations and address token balances, and read previously submitted machine monitoring metrics.

Connect with a Beaconcha.in API key from [API key management](https://beaconcha.in/user/api-key-management). API access and request limits depend on your subscription. Dashboard mutations require Orca; entity comparisons require Scale or Enterprise. Dashboards and groups are created in the provider web interface.

Paginated results include provider cursors. Pass the corresponding cursor back with the same filters to continue. Validator overview and balance lists have separate cursors; slot duty, deposit, and withdrawal lists also have separate cursors.

[API documentation](https://docs.beaconcha.in/api/overview)

## Triggers

Select a validator dashboard ID. Every 15 minutes its validators are checked for lifecycle status or slashing changes and for online/offline changes. Dashboards with more than 500 validators are read over several checks, so their changes can arrive later. The first check only records a starting point.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
