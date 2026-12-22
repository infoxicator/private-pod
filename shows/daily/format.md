# Infoxicator Daily Show — Show Bible & Format Spec

**Target runtime:** 5–6 minutes at 1× (~750–900 spoken words across 6 compact segments → ~2.5–3 minutes at **2× playback speed**)  
**Inspiration:** *The Hustle Daily Show* — upbeat, smart, conversational morning briefing tailored personally to **Ruben's day ahead**, with punchy music beds and crisp pacing built for 2× listening.  
**Sources:** Daily updates posted to **Kody** (`@rubencasas/podcast-inbox`) by Ruben’s 3 bots (`grok-bot`, `muse`, `chatgpt-dot`).

---

## 1. Rotating Casts & Chemistry

**Team UK is the default host duo**, with **Sophie** leading the show (cold open, hook, headlines anchor, main story framing, and sign-off) and **Oliver** as the upbeat, lively Southern British co-host. Rotate occasionally with **Team US** (`--cast us`) if you want a change of pace.

### Team UK — Default (`--cast uk` / `Sophie=en-gb-commercial-9,Oliver=en-gb-podcaster-1`)
- **Sophie (`en-gb-commercial-9`) — Lead Host & Anchor (Vale-inspired)**
  - Bright, warm, curious, expressive modern Southern British voice with sparkling energy, natural laughs, and crisp pacing.
  - Leads the cold open, hook, Hits & Headlines rundown, Main Story framing, and outro sign-off.
- **Oliver (`en-gb-podcaster-1`) — Upbeat British Co-Host**
  - Energetic, warm, witty Southern English radio-host delivery — lively, conversational, and quick with a smile (never flat or overly dry).
  - Riffs on 1–2 headlines and carries half of the Main Story debate.

### Team US — Rotating Alt (`--cast us` / `Claire=Sulafat,Mark=Achird`)
- **Claire (`Sulafat`) — Lead Host & Anchor**
  - Warm, quick-witted American female lead who drives the show and keeps the pace snappy.
- **Mark (`Achird`) — Co-Host & Storyteller**
  - Calm, conversational, dry-humored male co-host who adds concrete numbers and skeptical pushback.

- **Optional Guest Slot (per chapter only)**
  - If a day’s deep dive benefits from a specialist angle, swap the co-host on `04-main-story.txt` using `# speakers: Sophie=en-gb-commercial-9,Victor=Algenib` or `# speakers: Sophie=en-gb-commercial-9,Elena=Kore`. Never exceed 2 speakers in a single `.txt` file.

**Default `# style:` direction (2×-speed optimized):**
> Upbeat, warm, lively daily morning briefing podcast like The Hustle Daily Show, optimized for clean comprehension at 2x playback speed. Use measured, unhurried 1x delivery with crisp consonant enunciation, clean pauses between ideas, short natural sentences, bright chemistry, and zero rushed run-ons or deadpan delivery. Pronounce infoxication and infoxicator smoothly like intoxication with an F sound instead of T.

*(Pronunciation note: `pod.config.json` automatically maps `Infoxicator` → `In-fox-i-cator` and `infoxication` → `in-fox-i-cation` at TTS time so scripts can keep normal spelling.)*

---

## 2. Exact Episode Blueprint (6 Numbered Files — Personal-First, 2× Friendly)

`pod render` automatically mixes the broadcast theme music (`assets/music/intro.mp3`, `sting.mp3`, `outro.mp3`) around these exact `# role:` directives:

| File | `# role:` | `# chapter:` | Target words | Audio behavior |
|---|---|---|---:|---|
| `01-cold-open.txt` | `cold-open` | `Intro` | 15–20 words (~6s) | Dry voice, no music yet |
| `02-hook.txt` | `hook` | `none` *(folds into Intro)* | 35–50 words (~16s) | 5.0s full stomp-clap intro → music ducks under hook → 2.5s resolve |
| `03-your-day.txt` | `chapter` | `Your Day & Radar` | 220–280 words (~1.6 min) | **Lead with Ruben's personal day-planning items**: calendar/deadlines, Seaford weather & wing-foil conditions, pending reminders/tasks, open PRs/CFPs, Seaford local updates, anything to watch out for today. |
| `04-headlines.txt` | `chapter` | `Hits & Headlines` | 200–260 words (~1.5 min) | 2–3 tight tech/AI/MCP hits relevant to Ruben + optional 15s fun wild card. |
| `05-deep-dive.txt` | `chapter` | `<Short Punchy Story Title>` | 220–270 words (~1.6 min) | **Tight, punchy deep dive** (half the old length!): 1 clear tension, 2 concrete facts, 1 sharp takeaway for Ruben. |
| `06-outro.txt` | `outro` | `none` *(folds into Deep Dive)* | 30–40 words (~12s) | 3.5s music enter → ducks under sign-off → swells into final rock chord |

**Chapter list in Apple Podcasts:** 4 crisp chapters (`Intro`, `Your Day & Radar`, `Hits & Headlines`, `<Deep Dive Title>`). *(If there are no personal/local items on a quiet day, fold `03` and `04` cleanly rather than padding.)*

---

## 3. Editorial Selection Rules (From the 3 Bots’ Kody Drops)

1. **Personal & actionable comes FIRST.** Anything that helps Ruben plan his day — schedule, weather/wind/wing-foil, Seaford local alerts, conference/CFP deadlines, pending agent tasks, expiring perks/limits, or things to decide today — goes right up front in **Your Day & Radar**.
2. **Synthesize, never read bot logs sequentially.** Merge overlapping items from all 3 bots into one cohesive narrative.
3. **Keep the Deep Dive tight (~220–270 words).** Cut filler and repetition ruthlessly. One crisp setup, one surprising counter-fact or tension, one practical takeaway, then out.
4. **Noise filter:** Drop routine version bumps, minor chores, duplicate links, and vague notes without substance.
5. **Dedupe against history:** Check the last 14 days in Kody (`@rubencasas/podcast-inbox`). Never re-cover a story unless there is a genuine update.
6. **Ground every fact:** Only cite numbers, dates, forecasts, and quotes present in the Kody drops (or verified directly from linked sources). If a bot drop is missing, skip it silently.
7. **Credit contributing bots briefly in the outro.**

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

## 5. Gold-Standard Dialogue Template (Team UK Default — Sophie Lead)

### `01-cold-open.txt`
```text
# chapter: Intro
# role: cold-open
# speakers: Sophie=en-gb-commercial-9,Oliver=en-gb-podcaster-1

Sophie [warm]: Morning everyone! It's Tuesday, December twenty-second. I'm Sophie here with Oliver, and this is the Infoxicator Daily Show.
```

### `02-hook.txt`
```text
# chapter: none
# role: hook
# speakers: Sophie=en-gb-commercial-9,Oliver=en-gb-podcaster-1

Sophie [curious]: Ever wonder what happens when three AI bots actually share notes overnight instead of waking you up at four in the morning? Today we're digging into the biggest shift in personal agent workflows — plus the hits and headlines across AI, engineering, and your projects right after this.
```

### `03-headlines.txt`
```text
# chapter: Hits & Headlines
# role: chapter
# speakers: Sophie=en-gb-commercial-9,Oliver=en-gb-podcaster-1

Sophie: Right, let's kick off with some quick hits. First up, Cloudflare just pushed a major update to its developer CLI — and if you've ever lost half a morning to a stubborn Wrangler config, they're betting a typed workflow saves a lot of headaches.
Oliver [amused]: Honestly, anything that stops me debugging a half-remembered JSON flag before my first coffee gets my vote.
Sophie [laughing]: Fair point. Moving on — OpenAI's latest coding benchmark numbers landed overnight, and the interesting bit isn't the top-line score. Latency on smaller reasoning tiers dropped by nearly forty percent.
Oliver: That's the number that actually changes how you work. Nobody cares if a model is two percent cleverer when you're staring at a spinner for three minutes.
Sophie: Totally. And finally, a fun one before our main story — someone built a weekend script that turns git commits into a three-minute morning radio show. Which, honestly, feels a little close to home.
Oliver [amused]: Careful, Sophie — don't give away the secret sauce. Let's get into the big story.
```

### `04-main-story.txt`
```text
# chapter: Why Shared Agent Memory Changes Everything
# role: chapter
# speakers: Sophie=en-gb-commercial-9,Oliver=en-gb-podcaster-1

Sophie: Okay, onto today's main story. For the past year, everyone's been collecting specialist bots — one for research, one for code, one for daily triage. The catch is they all live in separate silos. Oliver, why does putting shared memory in the middle actually fix this?
Oliver: Because the bottleneck was never intelligence, it was handoffs. When three bots each have half the picture, you end up as the human clipboard copying context between them all day.
Sophie [warm]: Right — so when each bot drops a clean summary into Kody, one daily editor can pull the whole thread together overnight.
Oliver [dry]: Exactly. Instead of thirty raw pings, you get one calm six-minute show that actually connects the dots.
```

### `05-outro.txt`
```text
# chapter: none
# role: outro
# speakers: Sophie=en-gb-commercial-9,Oliver=en-gb-podcaster-1

Sophie [warm]: All right, that's going to do it for us today! Thanks so much for tuning in to the Infoxicator Daily Show. Today's briefings came in from Grok Bot, Muse, and ChatGPT Dot.
Oliver [warm]: Have a brilliant one out there, Ruben.
Sophie: We will see you tomorrow!
```
