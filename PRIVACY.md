# Privacy

Media Downloader is designed to be self-hosted on your own device or local network.

## Data Handled by the Application

- **Download history:** recent job metadata is stored locally in `download-history.json` on the machine running the server.
- **Downloaded media:** video, audio, thumbnail, and subtitle files are saved to your configured `downloadFolder`.
- **Browser preferences:** theme and UI preferences are stored in browser `localStorage`.
- **Authentication data:** when `lanAccess` is enabled, the server validates your configured `lanPin` and issues an in-memory session cookie.
- **Request logs:** when `logRequests` is `true`, request summaries are printed to server stdout. Set `logRequests` to `false` to disable them.

## Third-Party Tools & Websites

Media Downloader invokes `yt-dlp`, `ffmpeg`, and `ffprobe` locally and fetches metadata/media from the URLs you explicitly submit. Those sites and tools operate under their own terms and privacy policies.

## Your Choices

- Keep `lanAccess` disabled unless you need access from another device on your trusted home network.
- Review [SECURITY.md](SECURITY.md) before enabling LAN access.
- Clear `download-history.json` or browser site data at any time.
