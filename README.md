# Infoxicator Private Pod

Ruben Casas’s private, chaptered podcast. The `pod` CLI turns numbered scripts into MP3s and publishes them with a private RSS feed. A Cloudflare Worker checks the bearer token in the URL and serves the feed, artwork, and seekable audio from private R2. The workflow is inspired by [Flavio Copes’s private podcast](https://flaviocopes.com/private-podcast/).

## Install

Use macOS with Node.js 22.19+, npm, FFmpeg and FFprobe. Wrangler is installed by npm. The test suite also uses `xmllint`, included with macOS.

```sh
npm ci
npm run install-cli
export PATH="$HOME/.local/bin:$PATH"
pod --help
npm run check
npm test
```

Run `node bin/pod.mjs` from this directory as an alternative to changing your PATH. The PATH order matters if another program such as CocoaPods already provides a `pod` command.

## Try it locally

Use a throwaway token in a shell session. The tone backend exercises rendering and publishing without a Gemini API key.

```sh
export PODCAST_TOKEN="$(openssl rand -hex 32)"
pod render --segments examples/sample-episode --out out/sample.mp3 \
  --title "Private by Design" --mock-tts
pod set-cover assets/cover.jpg --local
pod publish --local --title "Private by Design" --audio out/sample.mp3 \
  --chapters out/sample.chapters.json --notes examples/sample-episode/notes.md
pod list --local
pod feed-url --local --copy
pod dev
```

Paste the copied URL into a local player or browser while the Worker is running. `pod dev` and `--local` use the same `worker/.wrangler/state` directory. Set `POD_R2_PERSIST` to an absolute path to use a separate local store. The loopback origin defaults to `http://127.0.0.1:8787` and can be overridden with `POD_LOCAL_BASE_URL`.

## Deploy and publish

1. Enable R2 in Cloudflare and set up a Workers subdomain for the account if needed. Authenticate via `npx wrangler login`, `CLOUDFLARE_API_TOKEN`, or macOS Keychain (`com.infoxicator.private-pod` / `cloudflare-api-token`).
2. Run `pod init --deploy`. It creates the feed token in macOS Keychain, provisions the private `infoxicator-private-podcast` R2 bucket, deploys the Worker, sets its `PODCAST_TOKEN` secret, and writes the initial feed and cover. It records the Workers origin in `pod.config.json`. You can pass `--base-url https://infoxicator-private-pod.<subdomain>.workers.dev` to set it explicitly. Keep the bucket’s public `r2.dev` URL and public custom domains disabled.
3. Set `GEMINI_API_KEY` in the environment, or save it with macOS Keychain Access as a generic password with service name `com.infoxicator.private-pod` and account `gemini-api-key`. The renderer defaults to `gemini-3.8-flash-tts`. Choose another model with `--model`, `POD_TTS_MODEL`, or `ttsModel` in the config, in that priority order. An installed `gemini-api` CLI can be used with `--tts-backend gemini-api` and its own authentication.

```sh
pod render --segments examples/sample-episode --out out/private-by-design.mp3 \
  --title "Private by Design"
pod publish --title "Private by Design" --audio out/private-by-design.mp3 \
  --chapters out/private-by-design.chapters.json --notes examples/sample-episode/notes.md
pod feed-url --copy
```

On macOS, open Podcasts and choose **File → Add a Show by URL**. On iPhone or iPad, open **Library** and choose **Add a Show by URL** from its menu. Paste the copied link and follow the show. The private URL grants access to the feed and media. Keep it out of shared notes, logs, and the public Apple Podcasts catalog. [Apple’s instructions for adding a show by URL](https://podcasters.apple.com/support/828-test-your-podcast)

### Move to pod.infoxicator.com

Once `infoxicator.com` is in a Cloudflare-managed zone, set `workers_dev` to `false` in `worker/wrangler.jsonc` and add this top-level property.

```json
"routes": [{ "pattern": "pod.infoxicator.com", "custom_domain": true }]
```

Run `pod init --deploy --base-url https://pod.infoxicator.com` and follow the updated URL in your podcast app. Existing episode GUIDs stay stable. The Workers subdomain stops serving requests after this change. [Cloudflare Worker custom domains](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/)

## Manage episodes

- `pod render --dry-run` shows the planned chapters, cast, backend, and model. The example scripts demonstrate the default hosts and a per-chapter guest. Use `--mock-tts` for a tone-based test.
- `pod list` reads the selected R2 index. Use `--cached` to read the latest local snapshot without contacting R2.
- Publishing the same slug and media again preserves its GUID and original publication date unless you pass `--date`. To publish different audio or chapter markers, use a new slug or delete the old episode first.
- `pod delete <slug>` updates the feed and removes the media and chapter file. If a publish or delete is interrupted, rerun the same command to finish syncing it. Run mutations from one publishing workspace at a time.
- `pod set-cover <image-path>` uploads a square 1400×1400 JPEG and refreshes the feed.
- `pod init --rotate --deploy` replaces the Keychain and Worker tokens and rewrites feed URLs. Follow the new URL on every device. If deployment is interrupted after rotation, rerun `pod init --deploy` to finish with the token already in Keychain.

The MP3 carries ID3v2.3 chapter frames. The feed also carries Podlove markers, Podcasting 2.0 chapter JSON, and Markdown-derived notes with timestamp links.

## Infoxicator Daily Show (Broadcast Format + Kody)

- **Show Bible**: [shows/daily/format.md](shows/daily/format.md) — 5–6 minute *Hustle Daily*-style format (tuned for **2× playback speed**, leading with personal day-planning radar, tight 1.5-min deep dive, and structured **Links & Things to Check Out** show notes) over `assets/music/{intro,sting,outro}.mp3`.
- **Broadcast mixing**: Use `# role: cold-open | hook | chapter | outro` in numbered `.txt` files (or pass `--music`) to render 44.1 kHz stereo 160 kbps MP3s at −16 LUFS with automatic music ducking and transition stings. Pass `--no-music` for voice-only mono rendering.
- **Kody package & CLI**: `@rubencasas/podcast-inbox` ([kody-package/](kody-package/)) stores bot briefings, curated drafts (`submit-draft`), and episode history. Run `pod inbox` to inspect today's drops or `pod daily` to produce & publish completely standalone (uses ChatGPT Dot's draft if present, else `gemini-4-neon`).
- **GitHub Actions cloud autopilot**: [.github/workflows/daily-podcast.yml](.github/workflows/daily-podcast.yml) runs `pod daily` automatically every morning at `06:45 UTC` and on manual `workflow_dispatch` (zero T3 Code or personal Mac needed).
- **Prompts & skills**:
  - Contributing bots (Grok Bot, Muse, ChatGPT Dot): [shows/daily/bot-drop-instructions.md](shows/daily/bot-drop-instructions.md)
  - Chief Editor prompt for ChatGPT Dot: [shows/daily/chatgpt-dot-editor-prompt.md](shows/daily/chatgpt-dot-editor-prompt.md)
  - Agent skills: [skills/podcast-editor/SKILL.md](skills/podcast-editor/SKILL.md) and [skills/podcast/SKILL.md](skills/podcast/SKILL.md)
