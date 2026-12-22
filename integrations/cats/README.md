# <img src="logo.png" height="20"> CATS

Manage candidates, job orders, companies, contacts, hiring pipelines, activities, tasks, and tags in CATS. Search recruiting records with keyword queries or structured filters, discover workflows and statuses, and inspect the connected site.

## API documentation

[Official CATS API v3 documentation](https://docs.catsone.com/api/v3/).

## Record events

Turn on **WebHooks** under **Administration → Integrations** in CATS, connect
your API key, then enable callbacks. Webhooks are registered and removed
automatically. Candidate, job, contact, company, activity, user, and pipeline
notifications include the record ID and event, such as `candidate.created`
for record `6089361`, plus any related details sent by CATS. Repeated deliveries
with the same signed request ID and event type are deduplicated.

See the [CATS setup guide](https://help.catsone.com/article/204-webhooks)
and [API webhook reference](https://docs.catsone.com/api/v3/#webhooks).

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).
