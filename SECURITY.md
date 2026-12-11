# Security Policy

Media Downloader takes security seriously. This document explains which versions receive security attention and how to report a vulnerability responsibly.

## Supported Versions

Security fixes are made against the latest version on the `main` branch.

| Version | Security updates |
| --- | --- |
| Latest `main` branch | Supported |
| Older revisions | Not guaranteed |

## Reporting a Vulnerability

**Do not report exploitable vulnerabilities in a public GitHub issue, discussion, or pull request.**

Use GitHub's **Report a vulnerability** option on the repository's Security tab to submit a private report when available, or contact the repository owner privately through their GitHub profile.

## Deployment Security Notes

- Keep `config.json`, `download-history.json`, PINs, and personal media out of Git.
- Keep `lanAccess` disabled unless needed on a trusted local network. When enabled, use a strong PIN (`lanPin` with 4+ digits) and never port-forward the server to the public internet.
- URL inspection and downloading validate `http://` / `https://` targets and block loopback/private-network IP ranges (SSRF protection). Do not disable these checks.
- Subfolder and library file paths are validated against path traversal outside `downloadFolder`.
- Keep Node.js, `yt-dlp`, `ffmpeg`, and `ffprobe` up to date.
