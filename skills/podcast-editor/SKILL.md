---
name: podcast-editor
description: Produce and publish a 5–6 minute episode of the Infoxicator Daily Show (3-host cast: Sophie, Claire, and Mark — powered by Dot, Muse, and Grok — with broadcast theme music, ducked beds, and bumper stings) from daily bot updates in Kody MCP, or from supplied material. Use for daily briefings, `/podcast-editor`, or when asked to edit and publish today's show.
---

# Infoxicator Daily Show — Podcast Editor

## Step 1: Load the Show Bible & Collect Inputs from Kody
1. Read `/Users/rubencasas/.t3/projects/private-pod/shows/daily/format.md` in full before writing a single word of dialogue.
2. Determine the target date (`YYYY-MM-DD`, default today in `Europe/London`).
3. Pull today's bot drops and the last 14 days of aired episodes from Kody (`@rubencasas/podcast-inbox`):
   - **Preferred (zero worker-days)**: run `pod inbox --date <YYYY-MM-DD> --json` (reads directly from `@rubencasas/podcast-inbox` durable storage using `kody-api-token` in macOS Keychain).
   - **Or via Kody MCP**: call `kody:@rubencasas/podcast-inbox/get-briefings` with `{ date: '<YYYY-MM-DD>' }`.
4. If one or two bots didn't post today, continue cleanly with the drops available and credit only the contributing bots in the outro. If zero drops exist, stop and tell the user rather than inventing news.

## Step 2: Editorial Triage (5–6 Minute Cut, Optimized for 2× Speed)
- **Lead with personal & day-planning items**: anything Ruben should know or plan around today (calendar, Seaford weather/wing-foil, local Seaford updates, deadlines/CFPs, pending tasks/agent runs) goes first in **Your Day & Radar** (220–280 words).
- Merge overlapping stories across the 3 bots — never read bot logs one-by-one.
- Select:
  - **2–3 Hits & Headlines** (200–260 words total): crisp tech/AI/MCP updates relevant to Ruben + optional 15s wild card.
  - **1 Tight Deep Dive** (220–270 words, ~1.5 min at 1×): cut bloat — 1 sharp tension, 2 concrete facts, 1 takeaway for Ruben.
- Cut routine maintenance noise, duplicate items, and already-covered stories unless there is a genuine update.
- Ground every claim in the Kody drops or directly fetched source URLs. Never fabricate stats or quotes.

## Step 3: Draft the 6 Numbered Scripts & Show Notes (3-Host Ensemble Cast)
Use the default **3-host cast** (`--cast bots`, auto-resolved via `pod.config.json` `botVoices`):
- **Sophie** (`en-gb-commercial-9`, bright modern British female — *powered by Dot*): solo on `01-cold-open.txt` and `02-hook.txt`, anchors every chapter, delivers the *"powered by Dot / Muse / Grok"* credit sign-off in `06-outro.txt`.
- **Claire** (`en-ie-podcaster-1`, warm lively Irish female — *powered by Muse*): pairs with Sophie on `03-your-day.txt` (and `05-deep-dive.txt` if Muse pitched the main story).
- **Mark** (`Achird`, sharp energetic American male — *powered by Grok*): pairs with Sophie on `04-headlines.txt` and `05-deep-dive.txt`.
- **Hard TTS rule:** Never put more than **2 speakers** inside a single `.txt` file.

Write into `/tmp/infoxicator-daily-<YYYY-MM-DD>/`:
1. `01-cold-open.txt` — `# chapter: Intro`, `# role: cold-open` (Sophie solo, 15–20 words).
2. `02-hook.txt` — `# chapter: none`, `# role: hook` (Sophie solo, 35–50 words, crisp tease mentioning Claire & Mark).
3. `03-your-day.txt` — `# chapter: Your Day & Radar`, `# role: chapter` (Sophie + Claire, 220–280 words, personal & Seaford day-planning radar).
4. `04-headlines.txt` — `# chapter: Hits & Headlines`, `# role: chapter` (Sophie + Mark, 200–260 words, 2–3 sharp X/Twitter & AI/MCP hits + optional fun wild card).
5. `05-deep-dive.txt` — `# chapter: <Short Story Title>`, `# role: chapter` (Sophie + Mark or Sophie + Claire, 220–270 words, tight punchy deep dive).
6. `06-outro.txt` — `# chapter: none`, `# role: outro` (Sophie solo, 30–45 words, warm credit sign-off: *"I'm Sophie, powered by Dot — with today's briefings from Claire, powered by Muse, and Mark, powered by Grok"* + links reminder + *"We will see you tomorrow!"*).
7. `notes.md` — concise Markdown show notes with bullet takeaways and a `## Links & Things to Check Out` section with clean clickable source links (do *not* write timestamps; `pod publish` injects exact `MM:SS` links automatically).

### Pre-Render Quality Gate (2× Playback Ready)
Check all files before calling `pod render`:
- Total spoken words between **720 and 920 words** (~5–6 min at 1× → ~2.5–3 min at 2×).
- Short, crisp 8–16 word sentences with clean period/em-dash beats (no tangled clauses that mush together at 2×).
- Zero raw URLs, file paths, CLI flags, or commit hashes in dialogue; zero banned AI clichés.
- Short 1–3 sentence turns; upbeat cues (`[upbeat]`, `[warm]`, `[curious]`, `[amused]`, `[laughing]`); never `[dry]`.

## Step 4: Render with Broadcast Music & Verify
Run from `/Users/rubencasas/.t3/projects/private-pod`:

```sh
pod render \
  --segments /tmp/infoxicator-daily-<YYYY-MM-DD> \
  --out /tmp/infoxicator-daily-<YYYY-MM-DD>/episode.mp3 \
  --title "<Episode Title>" \
  --music \
  --json
```

Verify the returned JSON:
- `broadcastMix: true`
- `duration` is in the 5–6 minute target range (290–390s; acceptable if light news day is slightly shorter)
- `chapters` has clean entries (`Intro`, `Your Day & Radar`, `Hits & Headlines`, `<Deep Dive Title>`).

## Step 5: Publish & Update Kody History
Publish with a date-specific slug (so retries update cleanly instead of duplicating):

```sh
pod publish \
  --title "<Episode Title>" \
  --audio /tmp/infoxicator-daily-<YYYY-MM-DD>/episode.mp3 \
  --chapters /tmp/infoxicator-daily-<YYYY-MM-DD>/episode.chapters.json \
  --notes /tmp/infoxicator-daily-<YYYY-MM-DD>/notes.md \
  --summary "<1-2 sentence listener summary>" \
  --slug "<YYYY-MM-DD>-daily" \
  --json
```

Then save today's episode title, main story topic, and headline topics to Kody at `podcast/history/recent` (keeping the last 14 days). Never print the private feed URL in logs or chat.
