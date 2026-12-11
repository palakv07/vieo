# Third-party notices

This project's own code is original. It talks to external services and downloads these packages through npm; their licenses apply to them, not to this project's source.

| Package | License | Notes |
|---|---|---|
| `ffmpeg-static` | GPL-3.0-or-later | npm installer that downloads an ffmpeg binary at install time. The binary is **not** committed to this repository. If you redistribute a bundle that contains the binary, GPL obligations apply to that bundle. The renderer prefers any ffmpeg on your machine that has the filters it needs, so this package is optional. |
| `ffprobe-static` | MIT | Downloads an ffprobe binary at install time. |
| `playwright` (optional) | Apache-2.0 | Only used for `research.mode: "browser"`. Drives your installed Google Chrome. |

External services (used through their public APIs under their own terms): Google Gemini API, OpenRouter, YouTube Data/Analytics API, Telegram Bot API, DuckDuckGo HTML search, Wikipedia API. You are responsible for complying with each service's terms of use and rate limits.

Run `npm ls --all` for the complete transitive dependency list.
