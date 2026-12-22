# Recruitee ATS integration

The current integration specification is maintained in [SPEC.md](../SPEC.md).

## Recruiting events

`recruiting_events` polls [ATS candidate search](https://docs.recruitee.com/reference/searchnewcandidates) every 15 minutes under the connection’s [personal token and hiring role](https://docs.recruitee.com/reference/getting-started). Enable `candidate_created` on a connection that can search candidates. No webhook or additional grants are required. The poll checks the exact company and token owner before every search.

Example: `eventId: 975539`, `candidateId: 975539`, `companyId: 5943`, `occurredAt: "2026-12-21T18:05:00.123Z"`, and `subtype: null`. The payload contains only the company ID and the candidate ID and original creation timestamp. The event and deduplication ID is `5943:candidate:975539` (company and candidate), not a provider webhook delivery ID. No candidate contact details, job details, or placements are included.

The first successful poll establishes a baseline without historical playback. Later polls read up to one hour of backlog with a one-minute delay for indexing. The start of a window is inclusive and its end is exclusive, using whole Unix seconds. If more results remain after 20 pages of 100, the poll discards the partial results and retries the oldest half on the next poll. The original upper bound is preserved until the entire window has been read. If a one-second window still exceeds the page budget, polling reports an error without skipping it.

API failures and detectable pagination drift, such as a changed result count, duplicates, or out-of-order results, produce no events or checkpoint change. Search uses page numbers, not a snapshot: changes that do not alter the visible count or order can still be missed. Candidates indexed after their window closes, deleted before observation, or no longer visible to the hiring role can also be missed.

Assignment, pipeline moves, deletion, and job publication, unpublication, and updates are not available as triggers. [Company webhooks](https://docs.recruitee.com/docs/webhooks) authenticate the company’s delivery, not which hiring roles may receive it. ATS search returns current records, not an event history, and the [partner timeline](https://docs.recruitee.com/reference/timeline) requires separate credentials.
