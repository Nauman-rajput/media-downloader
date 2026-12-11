<div align="center">

<img src="public/logo.jpg" alt="Media Downloader logo" width="112" height="112">

# Media Downloader

**A standalone, zero-dependency Node.js web UI for downloading videos and audio with `yt-dlp` and `FFmpeg`.**

[![Node.js](https://img.shields.io/badge/Node.js-22%2B-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![JavaScript](https://img.shields.io/badge/JavaScript-Vanilla-F7DF1E?logo=javascript&logoColor=111111)](https://developer.mozilla.org/en-US/docs/Web/JavaScript)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![CI](https://github.com/Nauman-rajput/media-downloader/actions/workflows/ci.yml/badge.svg)](https://github.com/Nauman-rajput/media-downloader/actions/workflows/ci.yml)
[![CodeQL](https://github.com/Nauman-rajput/media-downloader/actions/workflows/codeql.yml/badge.svg)](https://github.com/Nauman-rajput/media-downloader/actions/workflows/codeql.yml)

[Repository](https://github.com/Nauman-rajput/media-downloader) · [Releases](https://github.com/Nauman-rajput/media-downloader/releases) · [Issues](https://github.com/Nauman-rajput/media-downloader/issues) · [Security](SECURITY.md)

</div>

---

## Overview

Media Downloader is a self-hosted web interface for `yt-dlp` and `FFmpeg`, built with vanilla HTML, CSS, and JavaScript on a built-in-only Node.js 22+ server (`npm install` is not required). Inspect formats before downloading, queue multiple downloads concurrently with live Server-Sent Events progress, and browse or stream your downloaded library right in the browser.

## Screenshots

### Inspecting & Downloading a Video

![Media Downloader inspecting available streams and downloading a video with live progress](docs/screenshots/downloader-downloading.png)

## Features

- **Inspect before downloading** — preview video title, thumbnail, channel, duration, available subtitles, exact format IDs, resolutions (`2160p` down to `144p`), and playlist entries before starting.
- **Video & Audio modes** — download merged video (`MKV`, `MP4`, `WebM`) or extract audio (`MP3`, `M4A`, `Opus`, `FLAC`, `WAV`).
- **Live queue & SSE progress** — concurrent download queue with real-time progress bars, download speed, ETA, cancel/retry controls, and expandable `yt-dlp` logs.
- **Built-in library** — browse, search, preview-play (with HTTP byte-range streaming), download, or reveal saved files in your file manager.
- **Subfolder & naming control** — organize downloads into sanitized subfolders with optional custom filenames and thumbnail embedding.
- **Security & LAN access** — SSRF-safe URL validation, path-traversal guards, optional PIN-protected home Wi-Fi LAN access with brute-force lockout, and zero external npm dependencies.

## Requirements

- Windows, Linux, or macOS.
- **Node.js 22 or newer**.
- **yt-dlp** and **FFmpeg / FFprobe** (automatically extracted or installed by `setup.bat` / `setup.sh`).

## Installation & Quick Start

### 1. Clone the Repository

```bash
git clone https://github.com/Nauman-rajput/media-downloader.git
cd media-downloader
```

*(Or download a ZIP archive from [Releases](https://github.com/Nauman-rajput/media-downloader/releases) and extract it.)*

> No `npm install` is required — Media Downloader uses Node.js built-in modules only.

### 2. Windows (One-Click Setup)

Run **`setup.bat`** from Command Prompt, PowerShell, or by double-clicking it in File Explorer:

```cmd
setup.bat
```

On first run, `setup.bat` automatically:
1. Checks for **Node.js 22+** (and installs `OpenJS.NodeJS.LTS` via `winget` if missing).
2. Extracts the bundled FFmpeg tools (`ffmpeg/ffmpeg.zip`, `ffmpeg/ffprobe.zip`) and prepares `ffmpeg/yt-dlp.exe`.
3. Creates `Videos/` and generates `config.json` from `config.example.json` with your resolved `toolsFolder` path.
4. Verifies server files and starts Media Downloader at **http://localhost:8020**.

For subsequent launches, run either `setup.bat` or `START_DOWNLOADER.bat`.

### 3. Linux / macOS (One-Command Setup)

Make the scripts executable and run **`setup.sh`**:

```bash
chmod +x setup.sh start_downloader.sh
./setup.sh
```

On first run, `setup.sh` automatically:
1. Checks for **Node.js 22+** (and attempts installation if missing).
2. Installs `ffmpeg` and `ffprobe` if not already installed.
3. Downloads the latest `yt-dlp` binary into `ffmpeg/yt-dlp` if not found on `PATH`.
4. Creates `Videos/` and prepares `config.json` (or `config.linux.json`), verifies server files, and starts Media Downloader at **http://localhost:8020**.

For subsequent launches, run `./setup.sh`, `./start_downloader.sh`, or `npm start`.

### 4. Manual Launch

If Node.js 22+, `yt-dlp`, `ffmpeg`, and `ffprobe` are already on your `PATH`:

```bash
cp config.example.json config.json
npm start
```

Then open **http://localhost:8020** in your browser.

### 5. Docker

Build and run the containerized server (includes Node.js 22, FFmpeg, and `yt-dlp`):

```bash
docker build -t media-downloader .
docker run --rm -p 8020:8020 -v "$(pwd)/Videos:/downloads" media-downloader
```

## Configuration

Copy `config.example.json` to `config.json` (created automatically by `setup.bat` / `setup.sh`):

| Setting | Purpose | Default |
| --- | --- | --- |
| `downloadFolder` | Directory where downloaded files are saved | `"./Videos"` |
| `toolsFolder` | Folder containing `yt-dlp`, `ffmpeg`, and `ffprobe` | `"./ffmpeg"` |
| `port` | Local HTTP server port | `8020` |
| `logRequests` | Print request logs to stdout | `true` |
| `lanAccess` | Allow access from devices on the local network | `false` |
| `lanPin` | Numeric PIN (4+ digits) required when `lanAccess` is `true` | `""` |
| `maxConcurrentDownloads` | Maximum parallel downloads (`1`–`4`) | `2` |
| `defaultContainer` | Default video container (`mkv`, `mp4`, `webm`) | `"mkv"` |
| `defaultQuality` | Default quality (`best`, `2160`, `1440`, `1080`, `720`, `480`, `360`) | `"best"` |

Environment overrides: `DOWNLOADER_CONFIG_PATH`, `DOWNLOAD_FOLDER`, `TOOLS_FOLDER`, and `PORT`.

Keep private configuration, PINs, and `download-history.json` out of version control. Review [SECURITY.md](SECURITY.md) before enabling LAN access.

## Project Structure

```text
.
├── .github/            # Issue templates, PR template, CI, CodeQL, and Release workflows
├── public/             # Browser UI, styles, icons, and client-side logic
├── ffmpeg/             # Bundled FFmpeg archives and yt-dlp for Windows setup
├── tests/              # Automated Node.js test suite
├── server.js           # HTTP server, auth, SSE, and static asset handler
├── downloader-core.js  # URL/SSRF validation, yt-dlp args, queue, and history store
├── setup.bat           # Windows first-time setup & launcher
├── setup.sh            # Linux/macOS first-time setup & launcher
├── START_DOWNLOADER.bat
├── start_downloader.sh
├── Dockerfile
├── config.example.json
└── package.json
```

## Development

Run the automated test suite:

```bash
npm test
```

Start the server in development:

```bash
npm run dev
```

## Project Policies

- [Security Policy](SECURITY.md)
- [Privacy](PRIVACY.md)
- [Contributing](CONTRIBUTING.md)
- [Code of Conduct](CODE_OF_CONDUCT.md)
- [Support](SUPPORT.md)

## Troubleshooting

- **Server does not start:** confirm Node.js 22 or newer is installed (`node --version`).
- **Tools show as missing:** check the `toolsFolder` path in `config.json` or re-run `setup.bat` / `./setup.sh`.
- **A video site fails to extract:** update `yt-dlp` to the latest release (`yt-dlp -U`).
- **Cannot connect from phone:** verify `lanAccess: true`, a 4+ digit `lanPin`, and that both devices are on the same trusted Wi-Fi network.

## License

Media Downloader is released under the [MIT License](LICENSE).
