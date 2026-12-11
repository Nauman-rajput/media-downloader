# Contributing to Media Downloader

Contributions are welcome. Please keep changes focused, reviewable, documented, and compatible with the project's supported runtime.

## Before You Start

1. Check existing issues and pull requests to avoid duplicate work.
2. For a substantial feature or behavior change, open an issue first to discuss its scope.
3. For security vulnerabilities, follow [SECURITY.md](SECURITY.md). Do not open a public issue.

## Development Requirements

- Node.js 22 or newer.
- FFmpeg, FFprobe, and yt-dlp when testing downloads or post-processing.
- A modern browser for checking the interface.

The core application uses Node.js built-in modules and browser-native technologies. Avoid adding dependencies unless they provide clear value and are maintained.

## Workflow

1. Fork the repository and create a focused branch.
2. Make the smallest complete change that solves the problem.
3. Keep naming, formatting, and existing architectural patterns consistent.
4. Update documentation and tests when behavior or configuration changes.
5. Run the checks below.
6. Open a pull request using the repository template and explain the motivation, implementation, testing, and any compatibility impact.

## Quality Requirements

- Do not commit personal configuration, credentials, PINs, access tokens, downloaded media, or download history files.
- Do not weaken SSRF/URL validation, path traversal checks, origin validation, or LAN authentication controls.
- Handle errors without exposing secrets or unnecessary internal details to clients.
- Preserve existing behavior unless the pull request explicitly documents a breaking change.
- Keep changes accessible and usable on supported desktop and mobile browsers.

## Tests

Run:

```bash
npm test
```

## Pull Requests

A pull request should include:

- What changed and why.
- How the change was tested, including commands and environments.
- Screenshots or a short recording for visible UI changes.
- Relevant issue links.
- Any configuration, deployment, or security implications.

By submitting a contribution, you agree that it is provided under the project's [MIT License](LICENSE).
