# Infoxicator Daily Show — Show Bible & Format Spec

**Target runtime:** 6–8 minutes (~900–1,150 spoken words across 5 segments, plus ~25s of intro/sting/outro music)  
**Inspiration:** *The Hustle Daily Show* (Mark Dent & Katherine Laidlaw era) — crisp, irreverent, smart, conversational business/tech/AI morning briefing with real chemistry, punchy music beds, and zero corporate stiffness.  
**Sources:** Daily updates posted to **Kody** by Ruben’s 3 bots (`grok-bot`, `muse`, `chatgpt-dot`).

---

## 1. Rotating Casts & Chemistry

**Team UK is the default host duo**, with **Sophie** leading the show (cold open, hook, headlines anchor, main story framing, and sign-off) and **Oliver** as the dry-witted Southern British co-host. Rotate occasionally with **Team US** (`--cast us`) if you want a change of pace.

### Team UK — Default (`--cast uk` / `Sophie=en-gb-commercial-9,Oliver=en-gb-podcaster-1`)
- **Sophie (`en-gb-commercial-9`) — Lead Host & Anchor (Vale-inspired)**
  - Bright, warm, curious, expressive modern Southern British voice with sparkling energy, natural laughs, and crisp pacing.
  - Leads the cold open, hook, Hits & Headlines rundown, Main Story framing, and outro sign-off.
- **Oliver (`en-gb-podcaster-1`) — Co-Host & Dry-Witted Reactor**
  - Relaxed, intimate Southern English radio-host delivery (BBC Radio 4 meets *The Hustle Daily Show*) with understated dry humor, sharp pushback, and practical engineering instincts.
  - Riffs on 1–2 headlines and carries half of the Main Story debate.

### Team US — Rotating Alt (`--cast us` / `Claire=Sulafat,Mark=Achird`)
- **Claire (`Sulafat`) — Lead Host & Anchor**
  - Warm, quick-witted American female lead who drives the show and keeps the pace snappy.
- **Mark (`Achird`) — Co-Host & Storyteller**
  - Calm, conversational, dry-humored male co-host who adds concrete numbers and skeptical pushback.

- **Optional Guest Slot (per chapter only)**
  - If a day’s deep dive benefits from a specialist angle, swap the co-host on `04-main-story.txt` using `# speakers: Sophie=en-gb-commercial-9,Victor=Algenib` or `# speakers: Sophie=en-gb-commercial-9,Elena=Kore`. Never exceed 2 speakers in a single `.txt` file.

**Default `# style:` direction:**
> Upbeat, smart, dry-witted daily tech and business morning podcast like The Hustle Daily Show. Conversational, crisp pacing, warm chemistry, genuine reactions and light laughs, zero cheesy radio-DJ hype. Pronounce infoxication and infoxicator smoothly like intoxication with an F sound instead of T.

*(Pronunciation note: `pod.config.json` automatically maps `Infoxicator` → `In-fox-i-cator` and `infoxication` → `in-fox-i-cation` at TTS time so scripts can keep normal spelling.)*

---

## 2. Exact Episode Blueprint (5 Numbered Files)

`pod render` automatically mixes the broadcast theme music (`assets/music/intro.mp3`, `sting.mp3`, `outro.mp3`) around these exact `# role:` directives:

| File | `# role:` | `# chapter:` | Target words | Audio behavior |
|---|---|---|---:|---|
| `01-cold-open.txt` | `cold-open` | `Intro` | 15–22 words (~6s) | Dry voice, no music yet |
| `02-hook.txt` | `hook` | `none` *(folds into Intro)* | 50–65 words (~22s) | 6.5s full stomp-clap intro → music ducks under hook → 3.5s music resolve |
| `03-headlines.txt` | `chapter` | `Hits & Headlines` | 300–380 words (~2.2 min) | Dry voice; 3–4 punchy items + 1–2 quick co-host riffs; ends with 5.6s bumper sting |
| `04-main-story.txt` | `chapter` | `<Short Punchy Story Title>` | 500–640 words (~3.5–4.2 min) | Dry voice; rich two-way banter on the day's top story |
| `05-outro.txt` | `outro` | `none` *(folds into Main Story)* | 35–50 words (~14s) | 4.2s music enter → ducks under sign-off → swells into final rock chord |

**Chapter list in Apple Podcasts:** cleanly 3 tappable chapters (`Intro`, `Hits & Headlines`, `<Main Story Title>`).

---

## 3. Editorial Selection Rules (From the 3 Bots’ Kody Drops)

1. **Synthesize, never read bot logs sequentially.** Do *not* do "First from Grok Bot, next from Muse…". Merge overlapping stories from all 3 bots into one cohesive editorial rundown.
2. **Pick 1 Main Story + 3–4 Hits & Headlines:**
   - **Main Story**: the single topic with the highest strategic, technical, or cultural intrigue (ideally one with a real tension, trade-off, or surprising number to riff on).
   - **Hits & Headlines**: 3–4 distinct quick hits (each 45–90 words). Put the punchiest/most surprising item first and a lighter or offbeat closer last (classic Hustle pacing).
3. **Noise filter:** Drop routine version bumps, minor chores, duplicate links, and vague "check this out" notes without substance.
4. **Dedupe against history:** Check the last 14 days in Kody (`podcast/history/recent`). Never re-cover a story unless there is a genuine new development — if updating an earlier story, explicitly frame it as a follow-up (*"Remember that story we talked about Tuesday…"*).
5. **Ground every fact:** Only cite numbers, quotes, and product names present in the Kody drops (or verified directly from linked sources). If a bot drop is missing or empty, skip it silently — never invent filler.
6. **Credit the contributing bots briefly in the outro** (only the ones that actually contributed that day).

---

## 4. Writing for Ears (Not Eyes)

- **Short turns:** 1–3 sentences per turn. No 10-line monologues.
- **No raw syntax aloud:** Never read URLs, file paths, CLI flags, commit hashes, or exact semver strings. Say *"a new patch in the Cloudflare worker"*, never *"slash-worker-slash-index-dot-ts"*.
- **Natural speech:** Use contractions (*it's, we're, don't*), clean spoken numbers (*"about fourteen thousand"*, *"nearly a third"*), and crisp transitions.
- **Inline delivery cues (sparingly):** Place bracketed cues right after the speaker name only when a real shift in tone helps: `[warm]`, `[dry]`, `[curious]`, `[laughing]`, `[skeptical]`, `[amused]`, `[matter-of-fact]`.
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
Oliver [dry]: Honestly, anything that stops me debugging a half-remembered JSON flag before my first brew gets my vote.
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
