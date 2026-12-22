# Fingertip specification

## Status

Fingertip has closed and joined Linktree. On 2026-12-22 the
[official homepage](https://fingertip.com/) and
[closure page](https://fingertip.com/sunset) displayed the notice, dated
1 May 2026, and `GET https://api.fingertip.com/v1` returned HTTP 410 with
`{"error":"gone"}`.

This integration is retired. Provider operations and new connections are
unavailable.

## Compatibility

The API-key method (`api_key`), stored auth output (`token`), and the tool keys
below retain their input and output schemas. Every tool and authentication
attempt reports the closure without contacting Fingertip. All tools are marked
deprecated.
- `create_block`
- `create_contact`
- `create_page`
- `create_site`
- `delete_block`
- `delete_page`
- `delete_site`
- `get_blog_post`
- `get_page`
- `get_site`
- `get_site_analytics`
- `list_blocks`
- `list_blog_posts`
- `list_bookings`
- `list_contacts`
- `list_event_types`
- `list_form_responses`
- `list_form_templates`
- `list_invoices`
- `list_orders`
- `list_pages`
- `list_sites`
- `list_workspaces`
- `manage_booking`
- `update_block`
- `update_page`
- `update_site`

## Events and files

There are no triggers or event subscriptions, and no tool produces files.
