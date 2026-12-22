---
name: podcast-editor
description: Produce and publish a 6–8 minute episode of the Infoxicator Daily Show (The Hustle Daily Show style with broadcast theme music, ducked beds, and bumper stings) from daily bot updates in Kody MCP, or from supplied material. Use for daily briefings, `/podcast-editor`, or when asked to edit and publish today's show.
---

# Infoxicator Daily Show — Podcast Editor

## Step 1: Load the Show Bible & Collect Inputs from Kody
1. Read `/Users/rubencasas/.t3/projects/private-pod/shows/daily/format.md` in full before writing a single word of dialogue.
2. Determine the target date (`YYYY-MM-DD`, default today in `Europe/London`).
3. Using the **Kody MCP** tools, fetch:
   - Today's bot drops under `podcast/inbox/<YYYY-MM-DD>/` (`grok-bot`, `muse`, `chatgpt-dot`) — also search Kody memory for recent daily updates tagged for today if a bot used a slightly different key.
   - Recent episode memory at `podcast/history/recent` (last 14 days of covered headlines and main stories) and `pod list --cached` so you never repeat a story.
4. If one or two bots didn't post today, continue cleanly with the drops available and note only the contributing bots in the outro. If zero drops exist, stop and tell the user rather than inventing news.

## Step 2: Editorial Triage (6–8 Minute Cut)
- Merge overlapping stories across the 3 bots — never read bot logs one-by-one.
- Select:
  - **1 Main Story** (500–640 words, ~3.5–4.2 min): the single richest, most debatable, or highest-impact topic.
  - **3–4 Hits & Headlines** (300–380 words total, ~2.2 min): fast, punchy items with concrete numbers; end on a lighter/offbeat note when available.
- Cut routine maintenance noise, duplicate items, and already-covered stories unless there is a genuine update.
- Ground every claim in the Kody drops or directly fetched source URLs. Never fabricate stats or quotes.

## Step 3: Draft the 5 Numbered Scripts & Show Notes
Use **Team UK as the default host duo** (`--cast uk`: **Sophie** `en-gb-commercial-9` as lead host, **Oliver** `en-gb-concierge-3` as Manchester co-host), rotating to **Team US** (`--cast us`: **Claire** `Sulafat` as lead, **Mark** `Achird` as co-host) when rotating or requested. The female host leads the cold open, hook, headlines anchor, main story framing, and sign-off.

Write into `/tmp/infoxicator-daily-<YYYY-MM-DD>/`:
1. `01-cold-open.txt` — `# chapter: Intro`, `# role: cold-open` (15–22 words, dry greeting from Sophie/Claire with day, date, co-host, "Infoxicator Daily Show").
2. `02-hook.txt` — `# chapter: none`, `# role: hook` (50–65 words, wry tease of the main story by the lead host ending with *"…plus the hits and headlines right after this."*).
3. `03-headlines.txt` — `# chapter: Hits & Headlines`, `# role: chapter` (300–380 words, crisp lead rundown + 1–2 witty co-host reactions).
4. `04-main-story.txt` — `# chapter: <Short Story Title>`, `# role: chapter` (500–640 words, lively two-way banter with concrete facts and pushback).
5. `05-outro.txt` — `# chapter: none`, `# role: outro` (35–50 words, warm sign-off crediting today's contributing bots + *"We will see you tomorrow."*).
6. `notes.md` — concise Markdown show notes with bullet takeaways and clean clickable source links (do *not* write timestamps; `pod publish` injects exact `MM:SS` links automatically).

### Pre-Render Quality Gate
Check all 5 files before calling `pod render`:
- Total spoken words between **880 and 1,180 words** (hits 6–8 minutes with music).
- Zero raw URLs, file paths, CLI flags, or commit hashes in dialogue.
- Zero banned AI clichés (see `shows/daily/format.md`).
- Short 1–3 sentence turns; natural contractions; sparse bracketed cues (`[warm]`, `[dry]`, `[curious]`, `[laughing]`, `[amused]`).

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
- `duration` is in the 6–8 minute target range (360–510s; acceptable if light news day is slightly shorter)
- `chapters` has clean entries (`Intro`, `Hits & Headlines`, `<Main Story Title>`).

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
