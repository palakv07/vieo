# vieo

An autonomous short-video pipeline. It finds topics that already work in your niche, writes a looping script grounded in real web sources, **fact-checks it against fetched pages**, renders a vertical video, checks the frames, asks you to approve on Telegram (or locally), schedules the YouTube upload, drafts comment replies, and learns from the results.

AI calls go to **Google Gemini first** and fall back to **free OpenRouter models**. Nothing in this project uses a paid model, a local LLM, or a coding agent.

> **Status:** working code with a mocked-network test suite (see [Testing](#testing)). It has **not** been run against live Gemini, OpenRouter, YouTube, or Telegram accounts, on Windows, or with Windows speech voices. Section [Known limitations](#known-limitations) lists what to verify first.

## Pipeline

| # | Step | What it does | Needs |
|---|------|--------------|-------|
| 1 | `research` | Finds Shorts whose views are ≥ N× their channel's median. Real data only (no AI involved). | YouTube API key, **or** Playwright + Chrome, **or** a manual list |
| 2 | `hooks` | AI extracts reusable hook patterns; hooks that don't point to a real outlier are dropped. | AI |
| 3 | `strategy` | AI picks an unmade topic using your content map, lessons and outliers. | AI |
| 4 | `script` | Downloads source pages, then AI writes 12–16 lines (170–210 words by default) using only those sources. | AI + internet |
| 5 | `factcheck` | Extracts claims, retrieves evidence, judges each claim; up to 2 rewrites; then stops for human review. | AI + internet |
| 6 | `style` | Rotates visual styles for A/B comparison. | – |
| 7 | `video` | AI plans on-screen text as JSON; **local code** renders MP4 with ffmpeg (+ optional Windows voice). | ffmpeg |
| 8 | `framecheck` | Builds a contact sheet; a vision model inspects it and may patch the spec. If no vision model exists it says so. | vision model (optional) |
| 9 | `caption` | Title, description, tags, first comment, cover frame. | AI |
| 10 | `approval` | Sends the video to Telegram with Approve / Edit buttons, or writes `data/approvals/eNN.txt`. | Telegram (optional) |
| 11 | `publish` | Uploads to YouTube scheduled for `publish.postTime`; always writes a manual-upload package. | YouTube OAuth (optional) |
| 12 | replies | Drafts replies (keyword comments get your guide link, inserted by code, not by AI). | YouTube OAuth |
| 13 | analytics | After 3 days compares views to your normal. | YouTube OAuth |
| 14 | lesson / remix | Flops write a rule to `data/lessons.json`; hits queue 3 remake hooks. | AI |

Steps 1–10 run with `node vieo.mjs run`. Steps 11–14 run in `node vieo.mjs tick` (publishing only after approval).

## Architecture

```
vieo.mjs                      CLI
src/ai/                       provider layer
  gemini.mjs                  Gemini REST adapter (primary)
  openrouter.mjs              OpenRouter adapter (free models only)
  router.mjs                  retry, fallback, JSON repair, usage
  response-parser.mjs         tolerant JSON extraction
  schema-validator.mjs        JSON-schema subset validator
  config.mjs / errors.mjs     .env loading, validation, typed errors, secret redaction
src/research/                 web fetch/search, outlier discovery
src/agents/                   one module per stage group + prompts/ (editable markdown)
src/video/                    scene spec, ffmpeg wrapper, TTS, renderer, contact sheet
src/integrations/             YouTube, Telegram
src/safety/fs-guard.mjs       all file writes go through this
src/dashboard/                local read-mostly dashboard
```

### AI provider rules

* `generateText`, `generateStructured` (schema-validated JSON), `analyzeImage`.
* **Gemini first.** Transient errors (429 rate limit, timeouts, network, 5xx) are retried up to `AI_MAX_RETRIES` times with capped backoff, then the call falls through to OpenRouter. A server asking for a long wait (> 15 s) is not obeyed; the router moves on.
* **Falls through immediately** on: free quota exhausted, safety block, unsupported capability, or output that is still invalid after one repair request.
* **Stops with a clear error, no fallback, no retry** on: missing/invalid configuration, bad API key, malformed request, unknown model. These need you to fix something.
* If everything fails you get one error listing every attempt. If every failure was quota-related, the CLI says free quota is exhausted. Secrets are redacted from all messages.
* **Free-only enforcement for OpenRouter** (defence in depth): config rejects any model id not ending in `:free`; before each request the live catalog is checked (model exists, published pricing is zero); the model in the response must still be free or the result is discarded; `AI_ALLOW_PAID_MODELS` must be `false` or startup fails. This tool only ever requests `:free` models. If you want a hard billing guarantee independent of this code, keep no credits on the OpenRouter account.
* JSON mode is only requested from OpenRouter models that advertise it. Image input is only used with models whose catalog entry lists image input; it is never assumed.

### Research and fact-checking (no hidden browsing)

* Research outliers come from the YouTube Data API, Playwright, or your manual list. No AI is involved, so none of it can be invented.
* Topic sources come from DuckDuckGo's HTML endpoint and the Wikipedia API (both key-less) and are downloaded by this tool. The model only ever sees text we fetched, and it refers to sources by id; **URLs are attached by code**.
* Fact check verdicts: `supported` requires at least one quote that is verified to appear verbatim in a fetched page; otherwise the claim becomes `unverified`. Claims for which nothing relevant was retrieved are `unverified` without asking the model (its background knowledge is not evidence). `contradicted` and `major` flags block the run for human review after two rewrites; continue with `node vieo.mjs step factcheck --accept`.
* DuckDuckGo's HTML page can rate-limit or change layout. If search fails you will see `unverified` claims and warnings, not fabricated sources. You can also drop pages into your workflow by adding outliers or editing the script and re-running `factcheck`.

### Controlled execution (replaces a coding agent)

AI never writes or runs code or shell commands. It returns JSON (scene text, patches). Patches are limited to whitelisted fields with validated values; the renderer is fixed code that builds ffmpeg argument arrays (no shell). Writes are limited to `data/`, `output/`, `tmp/` with extension allow-listing, traversal/absolute/UNC/reserved-name rejection and symlink checks. If a render fails, stderr plus the spec go back to the model for a corrected **spec** (max 2 attempts); environment errors (missing ffmpeg/font) are reported instead.

## Requirements

* **Node.js 20 or newer** (22 LTS recommended). No Python needed.
* **An ffmpeg build with `drawtext`, `libx264` and `aac`.** The npm-bundled binary may lack `drawtext`; the tool detects this and uses another ffmpeg if available. On Windows: `winget install Gyan.FFmpeg`, reopen the terminal, then `node vieo.mjs doctor`.
* Optional: Google Chrome + `npm install playwright` for browser research.

## Windows setup

```powershell
git clone https://github.com/palakv07/vieo.git
cd vieo
npm install
copy .env.example .env
notepad .env
node vieo.mjs doctor
node vieo.mjs models
node vieo.mjs doctor --live
```

Fill `.env` (see below), edit `vieo.config.json` (niche, voice, searches/channels), then:

```powershell
node vieo.mjs plan          # research -> script -> fact check -> style (no video)
node vieo.mjs run           # everything up to approval
node vieo.mjs dashboard     # http://127.0.0.1:4777
node vieo.mjs approve e01   # if not using Telegram
node vieo.mjs tick          # publish approved + replies + analytics
node vieo.mjs schedule      # prints Task Scheduler commands; add --apply to create them
```

Add `--dry-run` to any command (or `DRY_RUN=true`) to prevent uploads, Telegram messages, and comments.

## Free-tier configuration

1. **Gemini (primary):** create a key in Google AI Studio (`https://aistudio.google.com/apikey`), set `GEMINI_API_KEY`. Run `node vieo.mjs models` and pick a model your key can use for `GEMINI_MODEL`.
2. **OpenRouter (fallback):** create a key at `https://openrouter.ai/keys`, set `OPENROUTER_API_KEY`. Run `node vieo.mjs models` to list currently free models (ids ending `:free`, with JSON/image support flags) and set `OPENROUTER_MODEL` (comma-separate several to try in order). Set `OPENROUTER_VISION_MODEL` only to a free model marked `img`.
3. **Quotas change.** Free-tier models, names and limits change without notice. Check each provider's current limits. When free quota runs out the tool reports it and stops; it never moves to a paid model. A normal run makes roughly 8–12 AI calls (more with rewrites, retries or repairs).

### Environment variables

| Variable | Purpose |
|---|---|
| `AI_PRIMARY_PROVIDER` / `AI_FALLBACK_PROVIDER` | `gemini` / `openrouter` (fallback may be `none`) |
| `GEMINI_API_KEY`, `GEMINI_MODEL` | Gemini |
| `OPENROUTER_API_KEY`, `OPENROUTER_MODEL`, `OPENROUTER_VISION_MODEL` | OpenRouter free models |
| `AI_ALLOW_PAID_MODELS` | must be `false` |
| `AI_REQUEST_TIMEOUT_MS`, `AI_MAX_RETRIES` | 90000 / 2 |
| `YOUTUBE_API_KEY` | research |
| `YOUTUBE_CLIENT_ID`, `YOUTUBE_CLIENT_SECRET`, `YOUTUBE_REFRESH_TOKEN` | publishing, comments, analytics |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` | approval |
| `FFMPEG_PATH`, `FFPROBE_PATH`, `VIDEO_FONT_FILE` | video overrides |
| `DRY_RUN` | `true` disables all outward actions |

## YouTube setup

1. Google Cloud Console → new project → enable **YouTube Data API v3** and **YouTube Analytics API**.
2. Credentials → **API key** → `YOUTUBE_API_KEY` (research).
3. OAuth consent screen (External, add yourself as test user) → Credentials → **OAuth client ID → Desktop app** → `YOUTUBE_CLIENT_ID` / `YOUTUBE_CLIENT_SECRET`.
4. `node vieo.mjs login` and approve access. The refresh token is saved to `data/secrets/` (git-ignored). In *Testing* mode Google expires refresh tokens after 7 days; re-run `login` when asked.
5. **Limitation:** uploads from an unverified API project are forced to **private**. Until you pass Google's audit, change visibility/schedule in YouTube Studio. The tool always writes `data/episodes/eNN/upload-package/` (video, cover, metadata) so you can upload manually.
6. The API cannot pin comments; the first comment is posted and you pin it in Studio.
7. Instagram Reels and TikTok publishing are **not implemented**.

## Telegram setup

Create a bot with `@BotFather`, set `TELEGRAM_BOT_TOKEN`, message your bot once, run `node vieo.mjs telegram-id`, set `TELEGRAM_CHAT_ID`. Only that chat can approve or edit. Telegram is polled during `tick`; run `node vieo.mjs watch` for near-instant responses. Without Telegram, use `node vieo.mjs approve eNN`.

## Video

The built-in renderer makes 1080×1920 videos: coloured background, wrapped and auto-fitted text, three styles (`clean-dark`, `neon`, `chapters`), number/question layouts. It is deliberately simple and deterministic; it does not do stock footage, animation beyond a fade, or word-by-word captions. Narration: on Windows `video.tts: "auto"` uses built-in SAPI voices (free, offline); elsewhere videos get a silent track with text timed by reading speed. Optional background music via `video.musicFile` (you are responsible for its licence).

## Testing

```powershell
npm test               # 51 tests, ~3 minutes (real ffmpeg renders)
npm run check          # syntax check of every file
npm run audit:deps     # fails on banned-vendor references or secret-shaped strings
```

Tests use mocked HTTP and placeholder keys only.

## Troubleshooting

* `No suitable ffmpeg found` → install a full ffmpeg build (see Requirements), or set `FFMPEG_PATH`.
* `No usable font found` → set `video.fontFile` (e.g. `C:\Windows\Fonts\arialbd.ttf`).
* `All configured AI providers failed … quota` → free quota exhausted; wait or add another free model.
* `Model … does not exist / not free` → run `node vieo.mjs models` and update `.env`.
* Many `unverified` claims → search backends were blocked or pages unreadable; check the warnings in `data/runs/<date>.json` (`factcheck.retrievalErrors`).
* `invalid_grant` on YouTube → run `node vieo.mjs login` again.

## Known limitations

* Not yet exercised against live APIs, on real Windows, with SAPI voices, real Chrome/Playwright research, or the Task Scheduler commands.
* Free models vary in quality; weaker ones may fail the strict script/JSON rules and trigger fallback or errors.
* Fact checking is retrieval-assisted, not infallible: it relies on pages DuckDuckGo/Wikipedia return. Treat it as a screen, not proof. Edited spoken text after approval is flagged as not re-checked.
* YouTube research via API costs quota (each search ≈ 100 units of the daily 10,000); keep `research.searches` short.

## Security

`.env`, `data/` (tokens, runs, videos) and credentials are git-ignored. The dashboard binds to `127.0.0.1`, checks the Host header, and protects its one write action with a per-start token. Telegram updates from other chats are ignored. Fetching local/private network addresses is refused. API keys travel in headers, not URLs, and are redacted from logs.
