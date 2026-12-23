# @rubencasas/podcast-inbox

## Intent

This private package provides the shared Kody storage space and typed contract for the **Infoxicator Daily Show**. Ruben's three personal bots (`grok-bot`, `muse`, and `chatgpt-dot`) submit one structured briefing per day; the podcast editor reads all contributions for that date alongside recent episode history so it can produce a 5–6 minute show starring **Sophie** (*powered by Dot*), **Claire** (*powered by Muse*), and **Mark** (*powered by Grok*) without repeating stories.

## How it works

- **Space**: Backed by this package's dedicated durable SQLite bucket (`packageStorage()`), with idempotent per-`(date, bot)` upserts so concurrent bot runs never overwrite each other.
- **Contributing bots**: Call `kody:@rubencasas/podcast-inbox/submit-briefing`.
- **Chief editor (ChatGPT Dot)**: Call `kody:@rubencasas/podcast-inbox/get-briefings`, save the 3-bot draft with `kody:@rubencasas/podcast-inbox/submit-draft`, and optionally fire `kody:@rubencasas/podcast-inbox/trigger-publish` to render & publish on GitHub Actions immediately.
- **Inspection**: Call `kody:@rubencasas/podcast-inbox/list-history` (read-only).
