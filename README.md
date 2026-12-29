# Infoxicator Private Pod

A **$0/month-hosted**, chaptered private podcast engine for Apple Podcasts — built for multi-host AI morning briefings.

The `pod` CLI turns numbered dialogue scripts into broadcast-mixed MP3s (44.1 kHz stereo, −16 LUFS, auto-ducked original music beds, bumper stings, and 4-layer Apple/Podlove/Podcasting 2.0 chapters) and publishes them to a token-gated **Cloudflare Worker + private R2** feed. Optionally pair it with **Kody** (`kody-package/`) and **GitHub Actions** so your AI bots drop daily notes and publish a fresh 5–6 minute episode automatically every morning.

Inspired by [Flavio Copes’s private podcast](https://flaviocopes.com/private-podcast/).

---

## How It Works

```text
Your AI Bots (or manual .txt scripts)
        │  submit-briefing / submit-draft (optional Kody inbox)
        ▼
  pod daily / pod render
        ├─ Gemini TTS (multi-speaker, up to 3 hosts across chapters)
        ├─ FFmpeg broadcast mix (intro bed + auto-ducking + bumper sting + outro chord)
        └─ ID3v2.3 + Podlove + Podcasting 2.0 JSON chapters + clickable show notes
        │
        ▼
  Cloudflare R2 (private bucket) ──► Cloudflare Worker (token-gated RSS + byte-range MP3)
                                             │
                                             ▼
                                   Apple Podcasts ("Add a Show by URL")
```

---

## What LLMs, Models & Services Are Required?

| Component | Required? | Default Used Here | Notes / Alternatives |
|---|---|---|---|
| **Cloudflare Workers + R2** | **Yes** (for private hosting) | Workers + private R2 bucket | Free tier covers ~1,500 episodes and zero egress fees. Keep public `r2.dev` disabled. |
| **Multi-Speaker TTS Model** | **Yes** (for real voices) | **`gemini-3.8-flash-tts`** (Google Gemini API) | Renders 1–2 speakers per chapter with distinct voices (`en-gb-commercial-9`, `en-ie-podcaster-1`, `Achird`, etc.). Use `--mock-tts` for free local tone tests. |
| **Script Editor LLM** | **Optional** | None (your own bot via `submit-draft`) | `pod daily` skips days without a draft. To have a Gemini model write one instead, choose it with `--editor-model` or `POD_EDITOR_MODEL`. The bundled GitHub Actions workflow never does. |
| **Broadcast Music (`assets/music/*.mp3`)** | **Included** | Original **Lyria 4** stomp-clap theme (`intro`, `sting`, `outro`) | Bundled and ready to use out of the box (pass `--no-music` for voice-only, or drop in your own MP3s). |
| **Kody Inbox (`kody-package/`)** | **Optional** | `@rubencasas/podcast-inbox` | Shared inbox for multi-bot daily drops. Don't use Kody? See [alternatives below](#dont-use-kody-alternatives) (a private Git repo, Notion/Slack, or direct `pod render`). |
| **GitHub Actions** | **Optional** | `.github/workflows/daily-podcast.yml` | Runs `pod daily` in the cloud every morning (`06:43` + `07:17 UTC` safety net) when a draft is ready, with cached static FFmpeg binaries. |

---

## Cost Breakdown (Per Episode & Monthly)

For a typical **5–6 minute daily episode** (~800 spoken words, ~6.5 MB MP3):

| Item | Per Episode | Daily (30 eps/mo) | Why |
|---|---:|---:|---|
| **Cloudflare Workers + R2** | `$0.00` | **`$0.00`** | Free tier: 100,000 Worker reqs/day, 10 GB R2 storage (~1,500 episodes), **$0 egress**. |
| **GitHub Actions** | `$0.00` | **`$0.00`** | Public repo: unlimited free minutes. Private repo: ~1.5 min/run (~45 min/mo vs 2,000 free min/mo). |
| **Gemini TTS (`gemini-3.8-flash-tts`)** | `~$0.02 – $0.05` | **`~$0.60 – $1.50`** | ~800 words of input text + ~5.5 min of generated 24 kHz audio (or `$0` within Gemini API free-tier limits where available). |
| **Script Editor LLM** | `$0.00 – $0.02` | **`$0.00 – $0.60`** | `$0` if you use an existing ChatGPT/Claude/Codex bot (or write scripts yourself); otherwise it depends on the Gemini model you choose. |
| **Total** | **`~$0.02 – $0.07`** | **`~$1 – $2 / month`** | Zero fixed monthly hosting cost. |

*(One-time optional cost if you compose your own custom theme song with Lyria instead of using the bundled `assets/music/*.mp3`: a few cents.)*

---

## Fork & Run Your Own in 10 Minutes

Works on **macOS, Linux, and Windows (WSL)**. macOS Keychain is used as an optional convenience; standard environment variables work everywhere.

### Prerequisites
- **Node.js 22.19+** and `npm`
- **FFmpeg + FFprobe** on your `PATH` (`brew install ffmpeg` on macOS, `apt install ffmpeg` on Linux)
- A free **Cloudflare** account (with R2 enabled) and a **Gemini API key** (`GEMINI_API_KEY`)

### 1. Fork, clone & install

```sh
git clone https://github.com/<your-username>/private-pod.git
cd private-pod
npm ci
npm run install-cli
export PATH="$HOME/.local/bin:$PATH"
npm run check && npm test
```

*(Or run `node bin/pod.mjs` directly instead of installing `pod` onto your `PATH`.)*

### 2. Customize 3 files for your own show

1. **[pod.config.json](pod.config.json)** — Copy from [pod.config.example.json](pod.config.example.json) and set your own `title`, `author`, `website`, `bucket`, `baseUrl`, `botVoices`, and (if using Kody) `kody.packageId`.
2. **[worker/wrangler.jsonc](worker/wrangler.jsonc)** — Change `"name"` and `"bucket_name"` to match your own Worker name and `pod.config.json` `"bucket"`.
3. **[shows/daily/format.md](shows/daily/format.md)** *(if using `pod daily`)* — Tailor the Show Bible, listener name, local radar beat, and host personalities to your life.

### 3. Deploy your private Cloudflare Worker + R2 feed

Authenticate Wrangler (`npx wrangler login` or set `CLOUDFLARE_API_TOKEN`), then run:

```sh
# macOS (stores feed token in Keychain automatically)
pod init --deploy

# Linux / CI (supply your own 64-hex token via env var)
export PODCAST_TOKEN="$(openssl rand -hex 32)"
pod init --deploy
```

`pod init --deploy` creates the private R2 bucket, deploys the Worker, installs `PODCAST_TOKEN` as a Worker secret, uploads `assets/cover.jpg`, and records your Workers URL in `pod.config.json`. Keep R2's public `r2.dev` URL disabled.

### 4. Render & publish your first episode

```sh
export GEMINI_API_KEY="your-gemini-api-key"

pod render --segments examples/daily-pilot --out out/pilot.mp3 \
  --title "My First Daily Show" --music

pod publish --title "My First Daily Show" \
  --audio out/pilot.mp3 \
  --chapters out/pilot.chapters.json \
  --notes examples/daily-pilot/notes.md

pod feed-url --print
```

Subscribe in **Apple Podcasts**:
- **macOS:** `File → Add a Show by URL`
- **iPhone / iPad:** `Library → ⋯ → Add a Show by URL`

> **Keep your private feed URL secret** — the token in the URL grants access to your feed and audio. To share an episode publicly (e.g. on X), export a local MP3/MP4 clip instead of sharing the URL.

### 5. Optional: Automate Daily Episodes on GitHub Actions (+ Kody)

1. Publish your own copy of [kody-package/](kody-package/) to Kody (updating `DEFAULT_REPO` in [kody-package/src/trigger-publish.js](kody-package/src/trigger-publish.js) or passing `{ repo: '<owner>/<repo>' }`) and put your package ID in `pod.config.json`.
2. In your fork's **GitHub → Settings → Secrets and variables → Actions**, add 4 repository secrets:
   - `PODCAST_TOKEN` — your 64-hex private feed token
   - `GEMINI_API_KEY` — Google Gemini API key
   - `CLOUDFLARE_API_TOKEN` — Cloudflare API token with R2 + Workers permissions
   - `KODY_API_TOKEN` — Kody API token for your inbox package
3. Enable GitHub Actions on your fork (GitHub disables `schedule:` crons on forks by default).
4. Point your bots at [shows/daily/bot-drop-instructions.md](shows/daily/bot-drop-instructions.md) and your chief editor bot at [shows/daily/chatgpt-dot-editor-prompt.md](shows/daily/chatgpt-dot-editor-prompt.md).

The workflow ([.github/workflows/daily-podcast.yml](.github/workflows/daily-podcast.yml)) caches static `ffmpeg` + `ffprobe` binaries via `actions/cache`, preserves `concurrency` (`infoxicator-daily-podcast`, `cancel-in-progress: false`), supports on-demand `workflow_dispatch`, and keeps GitHub `schedule:` crons (`06:43` + `07:17 UTC`) as a tertiary safety net. Because GitHub's free cron queue can lag by hours, [worker/src/scheduler.ts](worker/src/scheduler.ts) adds a punctual **Cloudflare Worker Cron Trigger** (`20,35,50 6-7 * * *` UTC) on the existing private-pod Worker that checks R2 `episodes.json`, Kody draft readiness, and live GitHub runs before dispatching `daily-podcast.yml` directly. To enable it on Cloudflare, add `GITHUB_DISPATCH_TOKEN` (a fine-grained PAT with `Actions: Read and write` on this repo), plus optional `KODY_API_TOKEN` and `ALERT_WEBHOOK_URL` Worker secrets, and deploy `worker/`.

### Don't Use Kody? Alternatives

Kody is completely optional — `pod render` and `pod publish` only need numbered `.txt` segment files. If you don't use Kody, here are three easy drop-in alternatives for collecting daily briefings from your bots:

1. **A Private Git Repository (simplest zero-service alternative):**
   - Have each bot commit a small daily note (`inbox/YYYY-MM-DD/<bot>.md` or `.json`) via the GitHub API or git push.
   - Trigger your GitHub Action on a morning cron (or `push` to `inbox/**`) to pass today's files to your LLM, write the numbered `.txt` segment scripts, and run `pod render --music` + `pod publish`.
2. **Direct CLI / Coding Agent (zero inbox at all):**
   - Ask Claude Code, Codex, or any local agent to gather your news/notes, write 4–6 numbered `.txt` files into a folder (following [shows/daily/format.md](shows/daily/format.md)), and run `pod render --segments <dir> --out out/ep.mp3 --music` followed by `pod publish`.
3. **Custom Source Adapters (`briefings/sources.mjs`) or Any Shared Workspace:**
   - Plug RSS feeds, Notion pages, Slack channels, GitHub Issues, or local files directly into [briefings/sources.mjs](briefings/sources.mjs) (see [briefings/README.md](briefings/README.md) for the adapter interface), or have your editor bot pull from whatever MCP/storage tool you already use.

---

## Try It Locally (No Cloud Accounts or API Keys Needed)

Test the entire render → publish → seekable RSS playback pipeline locally with `--mock-tts`:

```sh
export PODCAST_TOKEN="$(openssl rand -hex 32)"
pod render --segments examples/sample-episode --out out/sample.mp3 \
  --title "Private by Design" --mock-tts
pod set-cover assets/cover.jpg --local
pod publish --local --title "Private by Design" --audio out/sample.mp3 \
  --chapters out/sample.chapters.json --notes examples/sample-episode/notes.md
pod list --local
pod feed-url --local --print
pod dev
```

`pod dev` and `--local` share `worker/.wrangler/state` (override with `POD_R2_PERSIST`). Loopback origin defaults to `http://127.0.0.1:8787` (`POD_LOCAL_BASE_URL`).

---

## Pod Studio

Make a personal podcast in a local browser window. Start with a daily catch-up, a topic series, a travel guide, an episode you starred, or a format inspired by a public podcast. Foxi can search the web, read public links and browse the episode library. It prepares an episode plan, then researches, writes, voices and mixes it. Chat requests that change a routine or the feed show a confirmation card with the details. Finished episodes appear in Creations, where you can listen, read the transcript and add an episode to your private feed.

![Pod Studio in mock mode](docs/studio-mock.webp)

Use Node 22.19 or newer and FFmpeg with ffprobe. Run `npm ci` from the repository and use either the installed `pod` command or `node bin/pod.mjs`.

| Command | What it does |
| --- | --- |
| `pod studio --mock` | Opens an offline demo with mock replies, sample feed entries and synthetic test audio. Publishing only changes the mock feed. |
| `pod studio` | Starts Studio at `http://127.0.0.1:4321` with the configured Gemini models and private feed. |
| `pod studio --port 4322 --no-open` | Uses another loopback port and leaves opening the browser to you. |
| `pod studio --run-due` | Runs due routines and exits. Add `--mock` to exercise your isolated mock routines. |
| `pod studio --install-schedule` | Installs a macOS LaunchAgent for the signed-in user. It checks once a minute and uses the same state directory. |
| `pod studio --uninstall-schedule` | Unloads and removes the macOS LaunchAgent. |

Use the browser’s install or add-to-home-screen option to open Studio in a standalone window. The local server must be running. Set `studio.listener` for the greeting and `studio.model` to choose the Gemini model that chats, researches and writes. There is no default, because every episode is billed to your key. Until you set one, only `pod studio --mock` can make episodes. Voice generation uses `ttsModel`. Live generation uses `GEMINI_API_KEY` or the `gemini-api-key` entry in the configured macOS Keychain service. Private-feed actions use the existing Cloudflare and feed configuration. Settings shows each connection separately. If only R2 access is available, Studio can play published audio through a local cache with a 160 MB per-file limit. To enable publishing on another machine, copy the existing feed token from the main machine and set `PODCAST_TOKEN`.

Studio saves research, original drafts and the selected script as each stage completes. Retry uses the saved work. It repairs formatting locally, and style suggestions are separate from safety checks on spoken dialogue. Studio stores chats, attachments, preferences, jobs and creations in `POD_STATE_DIR/studio` (default `.pod-state/studio`). Mock mode uses a separate `studio/mock` directory. File limits are four per message, 3 MB each and 8 MB total. Supported files include PDFs, text, Markdown, calendar invites, emails, CSV and JPEG, PNG, WebP, GIF or HEIC images. Studio reads up to 180,000 characters per text file.

Routines use the selected local days, time and time zone. Studio catches up the most recent missed slot when it next starts. A running Studio handles its own schedule, so the headless command skips if the same state directory is busy. The LaunchAgent can run headlessly while the user is signed in and uses the login Keychain for live credentials. Routines save to Creations by default. Enable **Add to my feed automatically** on an individual routine to publish its future episodes. The existing GitHub Actions schedule appears as a read-only row.

**Costs.** Usage shows reported text and audio tokens, Google Search query counts and an estimated charge for supported models. Gemini 3.8 Flash TTS audio costs about US$0.014 per minute through 31 December 2026 and US$0.027 per minute from 1 January 2027, plus text input. Plan estimates use typical thinking and answer lengths, with a range for a targeted rewrite. The response limits are set higher to allow for longer thinking and double once if Gemini hits the limit. Completed, failed and cancelled episodes show the estimated cost from reported usage. Set your writing model's rates under `studio.prices`, keyed by model ID, as an array of per-million-token rates for input, output and cached input. [Gemini pricing](https://ai.google.dev/gemini-api/docs/pricing)

**Episode research.** Studio runs a focused lookup after approval and saves research that has usable sources. If the lookup fails, the episode stops before writing and Retry runs the lookup again. Retry reuses saved research when the episode stopped during a later step. Set `studio.maxSearchQueries` to change the target number of queries for a lookup (default six). Google can run more queries internally, and search allowances and account billing can affect the charge. Set the target to zero to skip web search. Studio marks those episodes on their episode page.

**Privacy.** Live mode sends relevant conversation, attachments, research and scripts to Google. Studio keeps written feedback local and translates supported preferences into recording directions. Kody is queried when you include the bot inbox. Apple receives show searches, and Studio reads metadata from the selected public feed. Cloudflare receives the finished audio, episode metadata and notes when you add an episode to the private feed. The browser receives neither service keys nor the feed token. On macOS, **Copy private feed link** writes the URL directly to the system clipboard.

## MCP Server for Your Agents

A remote MCP server on Cloudflare. An agent anywhere writes the script, and the server checks it, voices it, mixes the music and publishes it to your private feed when you ask. It uses the [MCP TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk) v2 over Streamable HTTP.

**Connect an agent.** In Claude, ChatGPT or any client that supports OAuth, add `https://infoxicator-pod-mcp.mcp-events.workers.dev/mcp` as a custom connector. Your browser opens once and asks for the access key. From a terminal:

```sh
claude mcp add --transport http --scope user private-pod https://infoxicator-pod-mcp.mcp-events.workers.dev/mcp
codex mcp add private-pod --url https://infoxicator-pod-mcp.mcp-events.workers.dev/mcp
```

Agents without a browser can send the access key as `Authorization: Bearer <key>`. Anyone with that key can spend your Gemini credit and publish to your feed, so treat it like a password.

| Tool | What it does |
| --- | --- |
| `get_format_guide` | Returns the formats (`daily`, `deep-dive`, `travel-guide`, `follow-up`, `show-inspired`, `custom`), hosts and writing rules. |
| `save_script` | Checks and saves the agent's script. Returns its length, cost per variation and style suggestions. |
| `render_variations` | Renders up to six named versions with different hosts, voices, delivery or music. |
| `check_variations` | Reports progress, then a playable link, length, chapters and cost. Links last a week. |
| `list_library` | Lists saved scripts, their variations and published episodes. |
| `get_episode` | Reads a saved script or a published episode's notes, for edits and follow-ups. |
| `publish_episode` | Adds one variation to the live feed. An existing episode is replaced only with `replace: true`. |

For example: *"Make a deep dive on durable objects. Give me the original, a calm late-night version and one with Mark instead of Claire."*

**How it works.** The [Worker](mcp/src/index.ts) is separate from the one that serves your feed. A Workflow runs each render, so it finishes even if the agent disconnects, and a small container runs FFmpeg with the same mixing code as the CLI. Scripts, voices and audio are kept under `mcp/` in the podcast bucket. A segment is voiced again only when its words, hosts, voices or delivery change.

**Deploy it.** You need Docker running and a Cloudflare plan with Containers. Set `PUBLIC_URL` in [mcp/wrangler.jsonc](mcp/wrangler.jsonc) to your own address first.

```sh
cd mcp
npx wrangler deploy
openssl rand -base64 32 | tr '+/' '-_' | tr -d '=\n' | npx wrangler secret put MCP_ACCESS_KEY  # save your own copy too
npx wrangler secret put GEMINI_API_KEY
```

Change `MCP_ACCESS_KEY` to stop old keys and audio links working. Agents that signed in through the browser stay connected until you delete the `OAUTH_KV` entries.

**Try it locally.** Copy `mcp/.dev.vars.example` to `mcp/.dev.vars`, then run `npm run dev -w mcp`. It uses test tones and local storage. `MCP_ACCESS_KEY=... node mcp/smoke.mjs [origin]` checks a running server from end to end.

## Move to a Custom Domain

Once your domain is on Cloudflare, set `"workers_dev": false` in [worker/wrangler.jsonc](worker/wrangler.jsonc) and add:

```json
"routes": [{ "pattern": "pod.yourdomain.com", "custom_domain": true }]
```

Then run `pod init --deploy --base-url https://pod.yourdomain.com` and subscribe to the updated URL (existing episode GUIDs stay stable).

---

## CLI Reference

| Command | What It Does |
|---|---|
| `pod init [--deploy] [--rotate] [--base-url <url>]` | Generates/rotates feed token, provisions R2 bucket, deploys Worker, sets `PODCAST_TOKEN`. |
| `pod render --segments <dir> --out <file.mp3> [--music \| --no-music] [--cast <preset>] [--mock-tts] [--dry-run]` | Synthesizes multi-speaker chapters via Gemini TTS and mixes broadcast music + chapters. |
| `pod publish --title <t> --audio <file.mp3> [--chapters <json>] [--notes <md>] [--slug <s>]` | Uploads audio/chapters to R2 and refreshes `feed.xml` (safe revision publishing on same-slug updates). |
| `pod daily [--date YYYY-MM-DD] [--cast bots\|uk\|us] [--force] [--dry-run]` | Pulls today's Kody draft, renders, publishes, and records episode history. |
| `pod inbox [--date YYYY-MM-DD] [--json]` | Inspects today's bot drops and custom draft in Kody. |
| `pod list [--local] [--cached]` | Lists published episodes from R2 (or local cache). |
| `pod delete <slug>` | Removes an episode and updates `feed.xml`. |
| `pod set-cover <image.jpg>` | Uploads square 1400×1400 cover artwork and refreshes `feed.xml`. |
| `pod feed-url [--copy \| --print] [--local]` | Prints or copies your private RSS feed URL. |
| `pod dev` | Runs the Worker locally with Wrangler against local R2 state. |

---

## Broadcast Format, Prompts & Agent Skills

- **Show Bible:** [shows/daily/format.md](shows/daily/format.md) — 5–6 minute 3-host format (**Sophie** UK anchor, **Claire** Irish local/personal radar, **Mark** US tech desk), tuned for **2× playback speed**.
- **Segment directives:** `# chapter: <title|none>`, `# role: cold-open | hook | chapter | outro`, `# speakers: Name=Voice,...` (max 2 speakers per `.txt` file; `botVoices` auto-resolves per chapter).
- **Bot prompts:** [shows/daily/bot-drop-instructions.md](shows/daily/bot-drop-instructions.md) and [shows/daily/chatgpt-dot-editor-prompt.md](shows/daily/chatgpt-dot-editor-prompt.md).
- **Agent skills:** [skills/podcast-editor/SKILL.md](skills/podcast-editor/SKILL.md) and [skills/podcast/SKILL.md](skills/podcast/SKILL.md).

## License

[MIT](LICENSE)
