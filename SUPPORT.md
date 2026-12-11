# Support

Use the channel that best matches the problem.

## Bug Reports

Open a GitHub issue using the Bug Report template. Include:

- Operating system and version.
- Node.js version (`node --version`).
- Media Downloader version or commit.
- Steps to reproduce and expected versus actual behavior.
- Relevant, redacted terminal or `yt-dlp` output.

Do not attach private configuration files, PINs, or unredacted network details.

## Feature Requests

Open an issue using the Feature Request template. Explain the use case, expected behavior, and any alternatives you have considered.

## Troubleshooting

- Confirm Node.js 22 or newer is installed.
- Confirm `yt-dlp`, `ffmpeg`, and `ffprobe` are detected in the UI status pill or `toolsFolder`.
- If YouTube downloads fail with extractor errors, update `yt-dlp` (`yt-dlp -U` or re-download the latest binary).
- For LAN access, verify `lanAccess: true`, a valid `lanPin`, and that your firewall allows the configured port on Private networks.

## Security Issues

Do not use public issues for vulnerabilities. Follow [SECURITY.md](SECURITY.md).
