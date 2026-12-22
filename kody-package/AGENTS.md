# @rubencasas/podcast-inbox (Agent Guide)

## Imports

```ts
import submitBriefing from 'kody:@rubencasas/podcast-inbox/submit-briefing'
import submitDraft from 'kody:@rubencasas/podcast-inbox/submit-draft'
import triggerPublish from 'kody:@rubencasas/podcast-inbox/trigger-publish'
import getBriefings from 'kody:@rubencasas/podcast-inbox/get-briefings'
import recordEpisode from 'kody:@rubencasas/podcast-inbox/record-episode'
import listHistory from 'kody:@rubencasas/podcast-inbox/list-history'
```

## Contributing Bots (`grok-bot`, `muse`, `chatgpt-dot`)

Call `submitBriefing` once per day with your bot slug (`grok-bot`, `muse`, or `chatgpt-dot`), today's Europe/London `date` (`YYYY-MM-DD`), 2–4 concise `headlines`, an optional `deepDive` pitch, and an optional `wildCard` fun closer.

```ts
import submitBriefing from 'kody:@rubencasas/podcast-inbox/submit-briefing'

await submitBriefing({
  bot: 'grok-bot',
  date: '2026-12-23',
  headlines: [
    {
      headline: 'Short concrete headline',
      summary: '1–2 factual sentences with concrete numbers.',
      whyItMatters: '1 sentence on why Ruben should care.',
      sourceUrl: 'https://example.com/story',
    },
  ],
  deepDive: {
    topic: 'Optional richer story worth 3–4 minutes of discussion',
    keyFacts: ['Concrete fact 1', 'Concrete fact 2'],
    angle: 'What makes this surprising, debatable, or strategically important',
    sources: ['https://example.com/deep-dive'],
  },
  wildCard: 'Optional quirky or fun closing item.',
})
```

If there is nothing worth covering today, call `submitBriefing({ bot: 'grok-bot', date: '2026-12-23', status: 'no-updates' })`.

## Podcast Editor

1. Call `await getBriefings({ date: '2026-12-23' })` to collect all bot drops and the last 14 days of aired episodes.
2. Draft & render the 6–8 minute episode using the Infoxicator Daily Show Bible (`shows/daily/format.md`).
3. After `pod publish`, call `await recordEpisode({ date, slug, title, mainStory, headlinesCovered, botsCredited, hostTeam, durationSec })`.

## Edge Cases

- All exports reject unknown keys at runtime.
- Re-submitting for the same `(date, bot)` updates in place rather than creating duplicates.
- `listHistory` uses `readOnlyPackageStorage()` and safely returns empty arrays before the first write.
