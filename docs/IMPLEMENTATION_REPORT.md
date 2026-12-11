# Implementation report

## Provenance and licensing

The reference project (a public GitHub repository) has **no license file and no `license` field in its `package.json`**. Under default copyright law that means all rights reserved, so this project was written without copying its source files, prompts or configuration. Only the repository's public README/setup text was read to learn the described behaviour (the 14-stage flow, CLI command names, integrations). Its `agents.mjs`, `lib/*`, `prompts/*` and `config.json` were deliberately not opened. All code, prompts, schemas, file names, config schema and data formats here are original. Ideas and workflow concepts are not copyrightable, but if you want to be safe, ask the original author for permission or a license before publishing. You may delete this section.

## Claude-dependent features and their replacements

| Original behaviour (from public docs) | Replacement |
|---|---|
| Headless Claude CLI for all text/JSON agents | `src/ai/` router: Gemini primary, free OpenRouter fallback, schema-validated JSON |
| Claude browsing YouTube via a Chrome MCP | `src/research/outliers.mjs`: YouTube Data API, or Playwright driving Chrome, or manual list. No AI involved |
| Claude web-searching claims | `src/agents/writing.mjs` + `src/research/web.mjs`: DuckDuckGo-HTML/Wikipedia search, page download, passage ranking, AI judges only supplied passages; quotes verified verbatim; URLs attached by code |
| Claude Code editing a companion project to build video | AI emits a scene-spec JSON; `src/video/render.mjs` renders deterministically with ffmpeg |
| "Fresh Claude" inspecting frames and fixing scenes | `framecheck`: contact sheet → Gemini/OpenRouter vision → whitelisted patches → re-render; explicit `skipped_manual` state otherwise |
| Claude drafting titles, replies, lessons, remixes | `caption`, `feedback` agents with schemas; keyword links inserted by code |

## New modules

`src/ai/*` (9 files), `src/research/{web,outliers}.mjs`, `src/agents/{common,schemas,discovery,writing,production,delivery,feedback}.mjs`, `src/video/{spec,ffmpeg,tts,render}.mjs`, `src/integrations/{telegram,youtube}.mjs`, `src/safety/fs-guard.mjs`, `src/{pipeline,store,project-config,scheduler}.mjs`, `src/dashboard/*`, `vieo.mjs`, 13 prompts, `scripts/*`.

## Preserved vs changed vs missing

**Preserved (re-implemented):** the 14-stage flow; outlier ≥ N× channel median; hook bank; content map; lessons obeyed by later scripts; loop script with line/word targets; fact-check with up to 2 rewrites; style rotation; contact-sheet frame check; title/description/tags/first comment/cover; Telegram approve/edit; scheduled YouTube upload; replies (drafts by default); day-3 analytics; hit→remix, flop→lesson; dashboard; status/plan/run/step/approve/tick/login/telegram-id/schedule commands; Windows Task Scheduler.

**Changed:** data formats and file names are new (nothing is read from the original's `data/`); config is `vieo.config.json`; env names use `YOUTUBE_*`; the video engine is a built-in ffmpeg renderer, much simpler than a dedicated animation project; dashboard is a status page rather than a node graph; `schedule` prints commands unless `--apply`; added `doctor`, `models`, `watch`, `fact-check`, `--dry-run`; the pipeline stops for review when fact-checking still fails, instead of publishing; the YouTube API cannot pin comments.

**Not implemented / incomplete:** Instagram Reels and TikTok publishing; Remotion/companion-project rendering; word-by-word captions and rich animation; music generation; non-Windows TTS; automatic discovery of new niche channels beyond API results.

## Required external things

Node 20+; an ffmpeg with drawtext/libx264/aac; Gemini key (free tier); optionally OpenRouter key + free model ids, YouTube API key and OAuth client, Telegram bot, Chrome + Playwright, Windows for SAPI voices and Task Scheduler.

## Tests

`npm test`: 51 tests, all passed in the development sandbox (Linux, Node 22, ffmpeg 6.1) with mocked HTTP and real ffmpeg rendering. Coverage: config and free-model enforcement, JSON parsing/validation, retry/fallback/timeout/quota/auth behaviour, malformed-JSON repair, vision gating, missing keys, fs-guard (traversal, UNC, drive letters, reserved names, symlinks, extensions), research parsing and API outlier maths, fact-check quote verification and review gate, spec patch whitelisting, publish scheduling maths, Telegram chat allow-list, dry-run, approve→publish path with mocked YouTube, reply drafting, analytics lesson/remix, and an audit that fails on banned-vendor references or secret-shaped strings. `npm run check`: 41 files syntax-checked. `npm run audit:deps`: clean.

**Not tested:** any live API call (no keys were available): Gemini request/response shapes follow the documented REST format but are unverified against the live service; OpenRouter catalog field names likewise; YouTube resumable upload, OAuth loopback login, Analytics API; Telegram multipart upload; Playwright/Chrome research (only the pure parsing is tested); Windows execution; SAPI narration; Task Scheduler creation; DuckDuckGo HTML parsing against the live page; music mixing; ffmpeg build available through `ffmpeg-static` on Windows (on the Linux build tested it lacked `drawtext`, which is why the renderer selects capable binaries).

## Defects found and fixed during development

1. The npm-bundled ffmpeg lacked `drawtext` → capability-aware binary selection and actionable error.
2. Text lines without ascenders drifted vertically in the renderer → baseline anchoring (verified visually on a contact sheet).
3. Test-fixture scripts violated the script length rule, which the pipeline correctly rejected → fixture corrected.
