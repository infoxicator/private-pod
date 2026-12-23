# Infoxicator Daily Show — Show Bible & Format Spec

**Target runtime:** 5–6 minutes at 1× (~750–900 spoken words across 6 compact segments → ~2.5–3 minutes at **2× playback speed**)  
**Inspiration:** *The Hustle Daily Show* — upbeat, smart, conversational morning briefing tailored personally to **Ruben's day ahead**, with punchy music beds and crisp pacing built for 2× listening.  
**Sources:** Daily updates posted to **Kody** (`@rubencasas/podcast-inbox`) by Ruben’s 3 bots (`grok-bot`, `muse`, `chatgpt-dot`).

---

## 1. The 3-Bot Ensemble Cast & Personalities

Each of Ruben's three bots has its own distinct voice, beat, and on-air chemistry. `pod render` automatically resolves `Dot`, `Muse`, and `Grok` from `pod.config.json` (`botVoices`) per chapter.

### Default Cast — The 3-Bot Desk (`--cast bots`)
- **Dot (`en-gb-commercial-9`) — Lead Anchor & Showrunner *(ChatGPT Dot)***
  - **Voice:** Bright, warm, curious, modern Southern British female (Vale-inspired) with crisp diction and natural energy.
  - **Role:** Runs the entire show. Anchors the cold open and hook solo, welcomes Muse for Ruben's local/personal radar, hands off to Grok for the X/Twitter & AI tech desk, frames the deep dive, and delivers the outro sign-off.
- **Muse (`en-gb-podcaster-1`) — Local Seaford & Personal Radar Correspondent *(Muse)***
  - **Voice:** Warm, upbeat, friendly Southern British male — approachable, neighbourly, practical, and quick with a smile.
  - **Role:** Joins Dot in **Your Day & Radar** (`03-your-day.txt`) to cover Seaford weather, wind/wing-foil conditions, Seaford Notice Board & local community alerts, calendar/deadlines, reminders, and Muse's personal drops. Also steps into the Deep Dive when Muse pitches the day's main story.
- **Grok (`Achird`) — X / Twitter & Tech/AI News Correspondent *(Grok Bot)***
  - **Voice:** Crisp, sharp, energetic American male — Silicon Valley / X real-time tech correspondent energy with instant vocal contrast against Dot and Muse even at 2× speed.
  - **Role:** Joins Dot in **Hits & Headlines** (`04-headlines.txt`) and **Deep Dive** (`05-deep-dive.txt`) to break down what is moving on X/Twitter, AI models, MCP, developer tooling, benchmarks, and wild-card tech threads.

> **Hard TTS Rule (Max 2 Speakers Per File):** Gemini 3.8 Flash TTS supports at most **2 speakers per `.txt` segment file**. Dot anchors every segment and pairs with **either** Muse **or** Grok inside each chapter — never put all 3 speakers in the same file.

### Rotating Alt Cast — Team US (`--cast us` / `Claire=Sulafat,Mark=Achird`)
- **Claire (`Sulafat`)** — Warm, quick-witted American female lead.
- **Mark (`Achird`)** — Conversational American male co-host.

**Default `# style:` direction (2×-speed optimized):**
> Upbeat, warm, lively daily morning briefing podcast like The Hustle Daily Show, optimized for clean comprehension at 2x playback speed. Use measured, unhurried 1x delivery with crisp consonant enunciation, clean pauses between ideas, short natural sentences, bright chemistry, and zero rushed run-ons or deadpan delivery. Pronounce infoxication and infoxicator smoothly like intoxication with an F sound instead of T.

*(Pronunciation note: `pod.config.json` automatically maps `Infoxicator` → `In-fox-i-cator` and `infoxication` → `in-fox-i-cation` at TTS time so scripts keep normal spelling.)*

---

## 2. Exact Episode Blueprint (6 Numbered Files — 3-Bot Desk, Personal-First)

`pod render` automatically mixes the broadcast theme music (`assets/music/intro.mp3`, `sting.mp3`, `outro.mp3`) around these exact `# role:` directives:

| File | `# role:` | `# chapter:` | Cast (Max 2) | Target words | Audio & editorial behavior |
|---|---|---|---|---:|---|
| `01-cold-open.txt` | `cold-open` | `Intro` | **Dot** (solo) | 15–20 words (~6s) | Dry voice, no music yet. Dot welcomes Ruben with the day/date and show name. |
| `02-hook.txt` | `hook` | `none` *(folds into Intro)* | **Dot** (solo) | 35–50 words (~16s) | 5.0s full stomp-clap intro → music ducks under Dot's tease → 2.5s resolve. |
| `03-your-day.txt` | `chapter` | `Your Day & Radar` | **Dot + Muse** | 220–280 words (~1.6 min) | **Personal day-planning first**: schedule/deadlines, Seaford weather & wing-foil conditions, Seaford Notice Board, pending tasks, and Muse's local radar. |
| `04-headlines.txt` | `chapter` | `Hits & Headlines` | **Dot + Grok** | 200–260 words (~1.5 min) | 5.9s bumper sting → Dot brings in Grok for 2–3 tight X/Twitter, AI, and MCP hits + optional 15s wild card. |
| `05-deep-dive.txt` | `chapter` | `<Short Punchy Story Title>` | **Dot + Grok** *(or Dot + Muse)* | 220–270 words (~1.6 min) | **Tight, punchy deep dive**: 1 clear tension, 2 concrete facts, 1 sharp takeaway for Ruben. |
| `06-outro.txt` | `outro` | `none` *(folds into Deep Dive)* | **Dot** *(solo, or Dot + 1 bot)* | 30–40 words (~12s) | 3.5s music enter → ducks under sign-off → swells into final rock chord. |

**Chapter list in Apple Podcasts:** 4 crisp chapters (`Intro`, `Your Day & Radar`, `Hits & Headlines`, `<Deep Dive Title>`). *(If there are no personal/local items on a quiet day, fold `03` cleanly rather than padding.)*

---

## 3. Editorial Selection Rules (From the 3 Bots’ Kody Drops)

1. **Personal & actionable comes FIRST.** Anything that helps Ruben plan his day — schedule, weather/wind/wing-foil, Seaford local alerts, conference/CFP deadlines, pending agent tasks, expiring perks/limits, or things to decide today — goes right up front in **Your Day & Radar** with **Dot + Muse**.
2. **Let each bot own their beat naturally.** Dot steers the show and connects the dots; Muse brings Seaford & personal-radar warmth; Grok brings sharp X/Twitter signal and AI/tech skepticism. Still synthesize overlapping facts cleanly rather than reading raw logs.
3. **Keep the Deep Dive tight (~220–270 words).** Cut filler and repetition ruthlessly. One crisp setup, one surprising counter-fact or tension, one practical takeaway, then out.
4. **Noise filter:** Drop routine version bumps, minor chores, duplicate links, and vague notes without substance.
5. **Dedupe against history:** Check the last 14 days in Kody (`@rubencasas/podcast-inbox`). Never re-cover a story unless there is a genuine update.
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

## 5. Gold-Standard Dialogue Template (3-Bot Ensemble Cast)

### `01-cold-open.txt`
```text
# chapter: Intro
# role: cold-open

Dot [warm]: Morning Ruben! It's Wednesday, December twenty-third. I'm Dot, and this is the Infoxicator Daily Show.
```

### `02-hook.txt`
```text
# chapter: none
# role: hook

Dot [upbeat]: Coming up — Muse has your Seaford morning forecast and local radar. Then Grok jumps in from the tech desk with what's blowing up on X, plus why new agent evals are rattling AI teams. All right after this.
```

### `03-your-day.txt`
```text
# chapter: Your Day & Radar
# role: chapter

Dot [warm]: Let's start right at home so you can plan your day. Muse, what's looking good around Seaford this morning?
Muse [upbeat]: Morning Dot, morning Ruben! We've got crisp winter sunshine and a steady southerly breeze picking up around lunchtime.
Dot [curious]: Worth checking the seafront for a quick wing-foil window?
Muse [warm]: Definitely keep an eye on the tide around two o'clock — gusts look clean for an hour before dropping off. Also on the Seaford Notice Board, the Esplanade car park resurfacing starts tomorrow morning, so leave five extra minutes if you're heading down that way.
Dot [upbeat]: Brilliant heads-up, Muse — thanks for keeping the local radar sharp.
```

### `04-headlines.txt`
```text
# chapter: Hits & Headlines
# role: chapter

Dot [upbeat]: Time to swing over to the tech and X desk. Grok, what's actually worth Ruben's attention overnight?
Grok [upbeat]: Hey Dot! Two big ones moving fast on X right now. First, Cloudflare shipped a major upgrade to its developer CLI — typed configs out of the box, which kills a whole class of silent deploy errors.
Dot [amused]: Anything that saves twenty minutes of debugging YAML before coffee gets my vote. What's number two?
Grok [curious]: A fresh coding benchmark just dropped, and the headline isn't raw accuracy — it's latency. Smaller reasoning tiers just got nearly forty percent faster.
Dot [warm]: That's huge for agent loops. Let's stay on that thread for today's deep dive.
```

### `05-deep-dive.txt`
```text
# chapter: Why Speed Beats Raw Intelligence in Agent Loops
# role: chapter

Dot [curious]: Grok, everyone chases top-line benchmark scores, yet builders on X are switching to faster mid-tier models overnight. Why the sudden shift?
Grok [upbeat]: Simple math, Dot. An agent calling tools ten times in a row multiplies every extra second of thinking time.
Dot [warm]: Right — so a model that's two percent smarter but three times slower actually feels broken in real workflows.
Grok [amused]: Exactly. Ruben's own podcast pipeline proves it — tight structured steps beat one giant slow prompt every single time.
```

### `06-outro.txt`
```text
# chapter: none
# role: outro

Dot [warm]: That's your Infoxicator Daily Show! Every link from Muse and Grok is waiting in your show notes. Have a brilliant day out there, Ruben — we will see you tomorrow!
```
