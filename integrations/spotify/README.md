# <img src="https://provider-logos.metorial-cdn.com/spotify.svg" height="20"> Spotify

Search tracks, artists, albums and playlists; read authenticated account context; manage playlists, track/album library and following; inspect listening history and control supported playback devices. Endpoint access depends on application quota mode and retained access. See [the specification](docs/SPEC.md) for explicit current/legacy selection and prerequisites. Playlist history is retained after unfollowing.

## Events

Enable `track_played` with a Spotify OAuth connection that grants `user-read-recently-played`. It checks your listening history every 15 minutes or more and reports new tracks with play time and context. It does not report podcast episodes or replay history from before activation. See [Recently Played Tracks](https://developer.spotify.com/documentation/web-api/reference/get-recently-played) and [the event contract](docs/SPEC.md).

## Tools

### Control Playback

Control Spotify playback on any connected device. Play, pause, skip, seek, adjust volume, toggle shuffle/repeat, transfer playback between devices, and add items to the queue. Also retrieve current playback state, available devices, and the user's queue.

### Get Album

Retrieve detailed information about an album including its metadata, track listing, and artwork. New-release browsing requires confirmed legacy endpoint access.

### Get Artist

Retrieve detailed information about an artist including their profile, top tracks, albums, and related artists. Albums support explicit paging; top tracks and related artists require confirmed legacy endpoint access.

### Get Recently Played

Retrieve the user's recently played tracks with timestamps and context information (e.g., which playlist or album the track was played from). Returns up to 50 recent tracks.

### Get Top Items

Retrieve the current user's most listened-to artists or tracks based on calculated affinity. Supports three time ranges: short-term (last 4 weeks), medium-term (last 6 months), and long-term (approximately one year).

### Get Track

Retrieve detailed information about one or more tracks including metadata, audio features (danceability, energy, tempo, etc.), and album info. Accepts up to 50 track IDs. Current endpoint mode performs bounded individual reads; audio features require confirmed legacy endpoint access.

### Get User Profile

Retrieve a Spotify user profile. Fetch the current authenticated user's full profile (including email, subscription, and country if scoped) or another user's public profile when confirmed legacy endpoint access permits it.

### Manage Following

Manage the user's followed artists, users, and playlists. Follow or unfollow artists/users, check follow status, list followed artists, and follow/unfollow playlists.

### Manage Library

Manage the user's Spotify library ("Your Music"). Save or remove tracks and albums, check if specific items are already saved, and list saved items with pagination.

### Manage Playlist

Create, update, and manage Spotify playlists. Supports creating new playlists, updating playlist details (name, description, visibility), adding or removing tracks, reordering items, and retrieving playlist contents. Also allows listing all of the current user's playlists.

### Search Catalog

Search across Spotify's catalog for tracks, artists, albums, and playlists using keyword queries. Results can be filtered by content type and market. Useful for finding specific music content or discovering new items matching a search term.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
