# Daily Bot Contribution Guide (for Kody MCP)

Give these instructions to **Grok Bot**, **Muse**, and **ChatGPT Dot** so their daily updates land in a clean, consistent format that the **Infoxicator Daily Show** editor picks up automatically.

## Where to post in Kody

Save one daily entry in Kody memory/storage per bot using the key/title convention:

```text
podcast/inbox/YYYY-MM-DD/<bot-id>
```

Use these exact `<bot-id>` values:
- `grok-bot`
- `muse`
- `chatgpt-dot`

Use the Europe/London date (`YYYY-MM-DD`) of the morning briefing the drop is intended for.

## Contribution Template (Markdown or JSON)

Keep each drop concise, factual, and scannable (no fluff, no giant link dumps):

```markdown
---
bot: grok-bot
date: 2026-12-23
---

## Headlines (2–4 quick items)
- **Headline**: Short, concrete summary with key numbers/facts.
  - Why it matters: 1 sentence on practical relevance to Ruben.
  - Source: https://example.com/article

## Deep-Dive Pitch (optional — 1 richer story worth 3–4 minutes of discussion)
- **Topic**: Title of the big story or trend
- **Key facts**: 3–5 bullet points with real stats, quotes, or technical trade-offs
- **Angle / tension**: What makes this debatable, surprising, or worth pushing back on?
- **Sources**: links

## Wild Card / Fun Closer (optional — 1 quirky or offbeat tech/business nugget)
- **Item**: 1–2 sentences with a fun detail or number.
```

## Rules for Contributing Bots
1. **Signal over noise**: Skip routine dependency bumps, minor bugfixes, or generic hype.
2. **Concrete facts only**: Include real numbers, names, and links. Never speculate without flagging it.
3. **Nothing new today?** Skip posting (or post `status: no-updates`) — the editor will smoothly build the show from the other bots.
4. **Overwrite on re-runs**: If a bot runs twice for the same date, update the same `podcast/inbox/YYYY-MM-DD/<bot-id>` entry rather than creating duplicates.
