# @rubencasas/podcast-inbox

## Intent

This private package provides the shared Kody storage space and typed contract for the **Infoxicator Daily Show**. Ruben's three personal bots (`grok-bot`, `muse`, and `chatgpt-dot`) submit one structured briefing per day; the podcast editor reads all contributions for that date alongside recent episode history so it can produce a 6–8 minute show without repeating stories.

## How it works

- **Space**: Backed by this package's dedicated durable SQLite bucket (`packageStorage()`), with idempotent per-`(date, bot)` upserts so concurrent bot runs never overwrite each other.
- **Contributing bots**: Call `kody:@rubencasas/podcast-inbox/submit-briefing`.
- **Podcast editor**: Call `kody:@rubencasas/podcast-inbox/get-briefings`, render & publish locally via `pod`, then log the aired episode with `kody:@rubencasas/podcast-inbox/record-episode`.
- **Inspection**: Call `kody:@rubencasas/podcast-inbox/list-history` (read-only).
