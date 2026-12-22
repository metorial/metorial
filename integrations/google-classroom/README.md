# Google Classroom

Manage courses, rosters, and assignments in Google Classroom. Create, update, and delete courses with metadata like name, section, and description. Add and remove students and teachers from courses, and manage course invitations. Create, retrieve, update, delete, and grade assignments, quizzes, and homework with support for materials like Drive files, YouTube videos, and URLs. Post and manage announcements, organize content with topics, and configure rubrics for assignments. Manage guardian relationships for students. Read and manage grading periods.

## Events

Enable **Published Coursework Changed** and select a course. The account needs coursework read access and the existing profile and email permissions; the course picker also needs course-list access. After a silent first check, checks run every 15 minutes.

`coursework.changed` reports currently published work, for example `{"courseId":"12345","courseWorkId":"56789","title":"Week 2","state":"PUBLISHED","creationTime":"2026-12-01T10:00:00Z","updateTime":"2026-12-02T10:00:00Z"}`. Retries reuse the same event ID for a coursework update time. Edits can coalesce; drafts, deletions, rosters, and submissions are not reported. See [Google Classroom coursework listing](https://developers.google.com/workspace/classroom/reference/rest/v1/courses.courseWork/list).

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
