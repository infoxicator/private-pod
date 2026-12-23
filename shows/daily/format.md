# Infoxicator Daily Show — Show Bible & Format Spec

**Target runtime:** 5–6 minutes at 1× (~750–900 spoken words across 6 compact segments → ~2.5–3 minutes at **2× playback speed**)  
**Inspiration:** *The Hustle Daily Show* — upbeat, smart, conversational morning briefing tailored personally to **Ruben's day ahead**, with punchy music beds and crisp pacing built for 2× listening.  
**Sources:** Daily updates posted to **Kody** (`@rubencasas/podcast-inbox`) by Ruben’s 3 bots (`grok-bot`, `muse`, `chatgpt-dot`).

---

## 1. The 3-Host Ensemble Cast (1-to-1 With Ruben's 3 Bots)

On air, the show uses crisp, natural human host names — never raw bot handles (`FoxDot`, `FoxGrok`, `MuseBot`) mid-episode — with a clean radio-style *"powered by Dot / Muse / Grok"* credit sign-off in the outro. `pod render` automatically resolves `Sophie`, `Claire`, and `Mark` from `pod.config.json` (`botVoices`) per chapter.

### Default Cast — The 3-Host Desk (`--cast bots`)
- **Sophie (`en-gb-commercial-9`) — Lead Anchor & Showrunner *(powered by Dot / `chatgpt-dot`)***
  - **Voice:** Bright, warm, curious, modern Southern British female (Vale-inspired) with crisp diction and natural energy.
  - **Role:** Runs the entire show. Anchors the cold open and hook solo, brings in Claire for Ruben's Seaford & personal radar, hands off to Mark for the X/Twitter & AI tech desk, frames the deep dive, and delivers the outro credit sign-off.
- **Claire (`en-ie-podcaster-1`) — Local Seaford & Personal Radar Correspondent *(powered by Muse / `muse`)***
  - **Voice:** Warm, lively, sunny Irish female — instant accent contrast with Sophie and Mark even at 2× speed.
  - **Role:** Joins Sophie in **Your Day & Radar** (`03-your-day.txt`) to cover Seaford weather, wind/wing-foil conditions, Seaford Notice Board & local community alerts, calendar/deadlines, reminders, and Muse's personal drops. Also steps into the Deep Dive when Muse pitches the day's main story.
- **Mark (`Achird`) — X / Twitter & Tech/AI News Correspondent *(powered by Grok / `grok-bot`)***
  - **Voice:** Crisp, sharp, energetic American male (the sole American voice on the desk) — Silicon Valley / X real-time tech correspondent energy.
  - **Role:** Joins Sophie in **Hits & Headlines** (`04-headlines.txt`) and **Deep Dive** (`05-deep-dive.txt`) to break down what is moving on X/Twitter, AI models, MCP, developer tooling, benchmarks, and wild-card tech threads.

> **Hard TTS Rule (Max 2 Speakers Per File):** Gemini 3.8 Flash TTS supports at most **2 speakers per `.txt` segment file**. Sophie anchors every segment and pairs with **either** Claire **or** Mark inside each chapter — never put all 3 speakers in the same file.

### Rotating Alt Casts
- `--cast oliver` (`Sophie=en-gb-commercial-9,Oliver=en-gb-podcaster-1`) — UK male co-host alternative
- `--cast us` (`Hannah=Sulafat,Mark=Achird`) — US duo alternative

**Default `# style:` direction (2×-speed optimized):**
> Upbeat, warm, lively daily morning briefing podcast like The Hustle Daily Show, optimized for clean comprehension at 2x playback speed. Use measured, unhurried 1x delivery with crisp consonant enunciation, clean pauses between ideas, short natural sentences, bright chemistry, and zero rushed run-ons or deadpan delivery. Pronounce infoxication and infoxicator smoothly like intoxication with an F sound instead of T.

*(Pronunciation note: `pod.config.json` automatically maps `Infoxicator` → `In-fox-i-cator` and `infoxication` → `in-fox-i-cation` at TTS time so scripts keep normal spelling.)*

---

## 2. Exact Episode Blueprint (6 Numbered Files — 3-Host Desk, Personal-First)

`pod render` automatically mixes the broadcast theme music (`assets/music/intro.mp3`, `sting.mp3`, `outro.mp3`) around these exact `# role:` directives:

| File | `# role:` | `# chapter:` | Cast (Max 2) | Target words | Audio & editorial behavior |
|---|---|---|---|---:|---|
| `01-cold-open.txt` | `cold-open` | `Intro` | **Sophie** (solo) | 15–20 words (~6s) | Dry voice, no music yet. Sophie welcomes Ruben with the day/date and show name. |
| `02-hook.txt` | `hook` | `none` *(folds into Intro)* | **Sophie** (solo) | 35–50 words (~16s) | 5.0s full stomp-clap intro → music ducks under Sophie's tease → 2.5s resolve. |
| `03-your-day.txt` | `chapter` | `Your Day & Radar` | **Sophie + Claire** | 220–280 words (~1.6 min) | **Personal day-planning first**: schedule/deadlines, Seaford weather & wing-foil conditions, Seaford Notice Board, pending tasks, and Muse's local radar. |
| `04-headlines.txt` | `chapter` | `Hits & Headlines` | **Sophie + Mark** | 200–260 words (~1.5 min) | 5.9s bumper sting → Sophie brings in Mark for 2–3 tight X/Twitter, AI, and MCP hits + optional 15s wild card. |
| `05-deep-dive.txt` | `chapter` | `<Short Punchy Story Title>` | **Sophie + Mark** *(or Sophie + Claire)* | 220–270 words (~1.6 min) | **Tight, punchy deep dive**: 1 clear tension, 2 concrete facts, 1 sharp takeaway for Ruben. |
| `06-outro.txt` | `outro` | `none` *(folds into Deep Dive)* | **Sophie** (solo) | 30–45 words (~14s) | 3.5s music enter → ducks under radio credit sign-off (*"I'm Sophie, powered by Dot, with Claire powered by Muse and Mark powered by Grok"*) → swells into final rock chord. |

**Chapter list in Apple Podcasts:** 4 crisp chapters (`Intro`, `Your Day & Radar`, `Hits & Headlines`, `<Deep Dive Title>`). *(If there are no personal/local items on a quiet day, fold `03` cleanly rather than padding.)*

---

## 3. Editorial Selection Rules (From the 3 Bots’ Kody Drops)

1. **Personal & actionable comes FIRST.** Anything that helps Ruben plan his day — schedule, weather/wind/wing-foil, Seaford local alerts, conference/CFP deadlines, pending agent tasks, expiring perks/limits, or things to decide today — goes right up front in **Your Day & Radar** with **Sophie + Claire**.
2. **Let each host own their beat naturally.** Sophie steers the show and connects the dots; Claire brings warm, breezy Seaford & personal-radar energy; Mark brings sharp X/Twitter signal and AI/tech skepticism. Still synthesize overlapping facts cleanly rather than reading raw logs.
3. **Human names during the show, bot credits in the outro.** Refer to hosts as **Sophie**, **Claire**, and **Mark** throughout the episode; save *"powered by Dot / Muse / Grok"* cleanly for `06-outro.txt` (only crediting bots that contributed today).
4. **Keep the Deep Dive tight (~220–270 words).** Cut filler and repetition ruthlessly. One crisp setup, one surprising counter-fact or tension, one practical takeaway, then out.
5. **Noise filter & history dedupe:** Drop routine chores, duplicate links, and anything already covered in the last 14 days in Kody unless there is a genuine update.
6. **Ground every fact:** Only cite numbers, dates, forecasts, and quotes present in the Kody drops (or verified directly from linked sources). If a bot drop is missing, skip it silently.
7. **Rich clickable show notes:** Include every interesting tweet, thread, Seaford post, release, or tool in the `links` array so Ruben can tap them after listening. Never read URLs aloud.

---

## 4. Writing for Ears (and 2× Playback Speed!)

Ruben usually listens at **2× speed**. Write specifically so 2× sounds snappy, crystal-clear, and effortless (while still feeling completely natural at 1×):

- **Short, clean sentences:** Aim for 8–16 words per sentence. Avoid nested parenthetical clauses — at 2× they blur together.
- **Natural breathing room:** Use crisp periods and em-dashes between distinct ideas so TTS leaves clean micro-beats rather than rushing straight from one fact into the next.
- **Short turns:** 1–3 sentences per turn. Crisp speaker handoffs reset listener attention at 2×.
- **No raw syntax aloud:** Never read URLs, file paths, CLI flags, commit hashes, or exact semver strings.
- **Spoken numbers & signposts:** Use clean spoken phrasing (*"just under seven percent"*, *"two things to plan around today"*) so key numbers land unmistakably at 2×.
- **Delivery cues (routed to metadata, never spoken):** Use `[upbeat]`, `[warm]`, `[curious]`, `[amused]`, `[laughing]` sparingly. Avoid `[dry]` or flat cues.
- **Banned AI clichés:** Never use *"Let's dive in"*, *"Welcome back to another exciting episode"*, *"game-changer"*, *"buckle up"*, *"without further ado"*, *"in today's fast-paced world"*, *"double-edged sword"*, *"let's unpack this"*.

---

## 5. Gold-Standard Dialogue Template (Sophie, Claire & Mark)

### `01-cold-open.txt`
```text
# chapter: Intro
# role: cold-open

Sophie [warm]: Morning Ruben! It's Wednesday, December twenty-third. I'm Sophie, and this is the Infoxicator Daily Show.
```

### `02-hook.txt`
```text
# chapter: none
# role: hook

Sophie [upbeat]: Coming up — Claire checks in with your Seaford morning radar and local alerts. Then Mark jumps on from the tech desk with what's blowing up on X, plus why speed is beating raw intelligence in agent loops. All right after this.
```

### `03-your-day.txt`
```text
# chapter: Your Day & Radar
# role: chapter

Sophie [warm]: Let's start right at home so you can plan your day. Claire, what's looking good around Seaford this morning?
Claire [upbeat]: Morning Sophie, morning Ruben! We've got crisp winter sunshine and a steady southerly breeze picking up around lunchtime.
Sophie [curious]: Worth keeping an eye on the seafront for a quick wing-foil window?
Claire [warm]: Definitely check the tide around two o'clock — gusts look clean for an hour before dropping off. Also on the Seaford Notice Board, the Esplanade resurfacing starts tomorrow morning, so leave five extra minutes if you're heading down that way.
Sophie [upbeat]: Brilliant heads-up, Claire — thanks for keeping the local radar sharp.
```

### `04-headlines.txt`
```text
# chapter: Hits & Headlines
# role: chapter

Sophie [upbeat]: Now let's swing over to the tech and X desk. Mark, what's actually worth Ruben's attention overnight?
Mark [upbeat]: Hey Sophie! Two big ones moving fast on X right now. First, Cloudflare shipped a major upgrade to its developer CLI — typed configs out of the box, which kills a whole class of silent deploy errors.
Sophie [amused]: Anything that saves twenty minutes of debugging config files before coffee gets my vote. What's number two?
Mark [curious]: A fresh coding benchmark just dropped, and the headline isn't raw accuracy — it's latency. Smaller reasoning tiers just got nearly forty percent faster.
Sophie [warm]: That's huge for agent loops. Let's stay on that thread for today's deep dive.
```

### `05-deep-dive.txt`
```text
# chapter: Why Speed Beats Raw Intelligence in Agent Loops
# role: chapter

Sophie [curious]: Mark, everyone chases top-line benchmark scores, yet builders on X are switching to faster mid-tier models overnight. Why the sudden shift?
Mark [upbeat]: Simple math, Sophie. An agent calling tools ten times in a row multiplies every extra second of thinking time.
Sophie [warm]: Right — so a model that's two percent smarter but three times slower actually feels broken in real workflows.
Mark [amused]: Exactly. Tight structured steps beat one giant slow prompt every single time.
```

### `06-outro.txt`
```text
# chapter: none
# role: outro

Sophie [warm]: That's your Infoxicator Daily Show! I'm Sophie, powered by Dot — with today's briefings from Claire, powered by Muse, and Mark, powered by Grok. Every link is waiting in your show notes. Have a brilliant day out there, Ruben — we will see you tomorrow!
```
