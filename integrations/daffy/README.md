# <img src="logo.png" height="20"> Daffy

Manage charitable donations through a donor-advised fund (DAF) platform. Create, list, retrieve, and cancel donations to over 1.7 million U.S. nonprofits. Check fund balances, view contribution history, and track donation statuses. Search and look up nonprofits by name or EIN. Create and manage Daffy Gifts — digital charity gift cards for recipients. Retrieve user profiles, causes, and public donation activity.

## Triggers

`donation_created` reports new donations and `gift_status_changed` reports Daffy gifts that are accepted, denied or claimed. Both are checked every 15 minutes. The first check records existing history without events. Histories longer than 40 pages per list are only checked at the first and last 20 pages.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
