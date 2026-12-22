# Buffer capabilities

Thirteen tools preserve the twelve original keys and add organization discovery. Current connections use authenticated GraphQL at `https://api.buffer.com`; unmarked stored tokens retain REST at `https://api.bufferapp.com/1`. New OAuth connections use the current authorization server, PKCE, explicit account/post scopes and single-use rotating refresh tokens. Personal API keys are verified by reading the actual account.

| Tool | Current API behavior |
| --- | --- |
| `get_user` | Actual account identity; nullable or unavailable legacy fields omitted. |
| `get_organizations` | Accessible organization IDs, names and actual channel counts. |
| `get_profiles` | One channel, channels in an organization, or across accessible organizations. |
| `get_updates` | Exact post or cursor pages of scheduled, sent or draft posts. Optional personal-key aggregate metrics. |
| `create_update` | One post per channel, including explicit drafts, queueing, scheduling and immediate publication. Not atomic across channels. |
| `edit_update` | Partial edit preserving omitted text, assets and schedule. |
| `delete_update` | Exact confirmed unpublished-post deletion. |
| `share_update` | Publish the existing queued post through editPost/shareNow; no duplicate post is created. |
| `manage_queue` | Experimental move-to-top; full reorder/shuffle retain legacy-only routes. |
| `manage_schedule` | Read day/time/paused schedule entries; writes retain legacy-only routes. |
| `get_interactions` | Legacy-only individual interaction records; no current equivalent. |
| `get_link_shares` | Legacy-only network-wide URL counts; no current equivalent. |
| `get_configuration` | Experimental service/channel-type content capability catalog; legacy response retained for legacy connections. |

GraphQL partial/error envelopes and typed mutation failures never report success. Transport errors retain only validated numeric HTTP status and a static remediation; raw response text and transport ancestry are discarded. Redirects are disabled, requests are bounded by timeouts, path IDs are encoded, and mutations are not automatically retried. File URLs are inputs consumed by Buffer, not downloaded tool outputs.

The private suite uses independent fixed-host identity/readback and preregistered owned-draft cleanup. Queue, publishing and legacy schedule effects require explicit isolated fixture authorization. Published posts/history are retained only under an irreversible-effect gate, without a fabricated deletion or cleanup claim. Live verification is separate from static checks.

## Post events

Enable `post_created` on a current GraphQL connection with
[`account:read` and `posts:read`](https://developers.buffer.com/guides/authentication.html#scopes).
It polls [accessible organizations](https://developers.buffer.com/examples/get-organizations.html)
and uses the documented [`createdAt` filter](https://developers.buffer.com/guides/efficient-api-usage.html)
and [post cursors](https://developers.buffer.com/examples/get-paginated-posts.html).
It emits `post.created`; the event ID combines organization and post ID.
Example: `{"organizationId":"org-id","postId":"post-id","channelId":"channel-id","channelService":"linkedin","status":"draft","text":"Example","createdAt":"2026-01-01T00:00:00Z"}`.

Polling runs every 15 minutes with a two-minute visibility delay and no
historical events on activation. Each poll reads up to 20 pages and resumes
the same creation window on the next run when more pages remain. The next
window starts only after all still-accessible organizations from the current
window have been scanned; newly accessible organizations join the next window.
Posts deleted before observation or visible only after their window closes
can be missed. Publication events are not inferred from `createdAt` or
scheduled `dueAt`; the [post filters](https://developers.buffer.com/reference.html)
do not document a `sentAt` window. Legacy REST connections must reconnect.
