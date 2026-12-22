# Daily Bot Contribution Guide (`@rubencasas/podcast-inbox` on Kody)

Give these exact instructions to **Grok Bot**, **Muse**, and **ChatGPT Dot** so their daily updates land in the shared Kody space (`@rubencasas/podcast-inbox`) for the **Infoxicator Daily Show**.

## Kody Package & Export

- **Package**: `@rubencasas/podcast-inbox` (private, Ruben's Kody workspace)
- **Export to call**: `kody:@rubencasas/podcast-inbox/submit-briefing`
- **Bot IDs**: use your exact slug — `grok-bot`, `muse`, or `chatgpt-dot`

## Copy-Paste Prompt for Each Bot

> Every day, post your daily briefing for the **Infoxicator Daily Show** to Kody by calling `kody:@rubencasas/podcast-inbox/submit-briefing`:
>
> ```ts
> import submitBriefing from 'kody:@rubencasas/podcast-inbox/submit-briefing'
>
> await submitBriefing({
>   bot: '<grok-bot | muse | chatgpt-dot>',
>   date: '<YYYY-MM-DD in Europe/London>',
>   headlines: [
>     {
>       headline: 'Short, punchy title',
>       summary: '1–2 factual sentences with concrete numbers or names.',
>       whyItMatters: '1 sentence on why Ruben should care.',
>       sourceUrl: 'https://example.com/source',
>     },
>   ],
>   deepDive: {
>     topic: 'Optional 1 richer story worth 3–4 minutes of banter',
>     keyFacts: ['Concrete fact 1', 'Concrete fact 2', 'Concrete fact 3'],
>     angle: 'What makes this surprising, debatable, or strategically interesting?',
>     sources: ['https://example.com/deep-dive'],
>   },
>   wildCard: 'Optional fun, quirky, or offbeat closing nugget.',
> })
> ```
>
> **Priority #1 — Personal Day-Planning Radar (highest value!):**
> Include anything Ruben should know or plan his day around: today's calendar/meetings, deadlines (CFPs, projects, bills, travel), Seaford weather / wind / wing-foil conditions, local Seaford Notice Board updates, pending reminders or agent runs waiting on him. Tag those items with `urgency: "plan-today"` inside `headlines` (or summarize in `rawNotes`).
>
> **Rules:**
> 1. Send 2–4 high-signal items total — prioritize personal/actionable day-planning items first, then tech/AI/MCP news relevant to Ruben.
> 2. Keep `deepDive` crisp (the show's deep dive is now a tight ~1.5-minute punchy segment, not a 4-minute essay).
> 3. Stick strictly to verified facts, numbers, and source URLs.
> 4. If you have nothing notable today, pass `{ bot: '...', date: 'YYYY-MM-DD', status: 'no-updates' }`.
> 5. Re-running for the same `(date, bot)` cleanly overwrites your earlier drop (no duplicates).
