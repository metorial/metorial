# <img src="logo.svg" height="20"> SmugMug

Manage SmugMug albums, images, folders, and page nodes. Upload photos or videos from a directly accessible URL, update captions and keywords, move or collect images, search content, and browse paginated album images, comments, and child nodes. Retrieve the authenticated account with `get_user` by omitting `nickname`.

Read image metadata and available media-size details, export image details and EXIF metadata to a downloadable JSON file, update your public biography, list watermarks, and retrieve album sharing links. Media URLs returned by SmugMug can require OAuth access for private content; the metadata export does not download the photo or video itself.

Connect through OAuth 1.0a with read-only, read-and-add, or full permissions, or supply an existing consumer key/secret and access token/secret. Access tokens do not expire unless revoked. The connection has no additional configuration fields.

## Triggers

**New Album Image** checks a selected album (by album key) every 15 minutes and reports photos and videos added to it, including items moved or collected into the album. The first check only records what is already there. Items added and removed between two checks are not reported, and albums with more than 10,000 items are not supported.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
