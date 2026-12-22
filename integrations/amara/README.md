# <img src="logo.png" height="20"> Amara

Manage video subtitles, captions, and translations on the Amara platform. Add and manage videos from YouTube, Vimeo, or direct URLs. Create, upload, download, inspect version history, and edit subtitles in multiple formats (DFXP, SRT, VTT, SSA, SBV) across any supported language. Perform subtitle workflow actions including saving drafts, publishing, approving, and rejecting. Add notes to subtitle sets for collaborator communication. Manage teams with configurable membership policies and role-based access control. Organize videos into projects, handle team membership applications, and configure team language preferences. Track and manage multi-stage subtitle requests with assignees, due dates, and workflow stages. View activity logs for videos, teams, and users. View user profiles, send messages to users or teams, and retrieve supported languages.

API reference: [Amara API docs](https://apidocs.amara.org/). Downloads are available through Get Subtitles by choosing a non-JSON format. API access and write permissions depend on the account and team.

## Triggers

Activity triggers check a team, video or user every 15 minutes for video, subtitle, comment, membership and subtitle request activity. The team subtitle notification trigger reports subtitles published or unpublished, read from the notification history of an Enterprise team that has callbacks enabled by Amara. The first check records a baseline; very busy sources are drained over several checks.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
