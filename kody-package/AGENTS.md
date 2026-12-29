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

## Podcast Editor (ChatGPT Dot & Daily Autopilot)

1. Call `await getBriefings({ date: '2026-12-23' })` to collect all bot drops and the last 14 days of aired episodes.
2. Draft the 5–6 minute episode (~750–900 spoken words, 2×-speed friendly) using the **3-host cast** (`cast: 'bots'`, strictly max 2 speakers per segment file; use natural human names on air and credit *"powered by Dot / Muse / Grok"* in `06-outro.txt`):
   - **Sophie** (*powered by Dot*): Lead Anchor (solo cold-open, hook, outro; anchors every chapter).
   - **Claire** (*powered by Muse*): Local Seaford & Personal Radar correspondent (`03-your-day.txt` with Sophie).
   - **Mark** (*powered by Grok*): X/Twitter & Tech/AI News correspondent (`04-headlines.txt` and `05-deep-dive.txt` with Sophie).
3. Save the draft with `await submitDraft({ authorBot: 'chatgpt-dot', date, title, summary, cast: 'bots', notesMd, links, segments })`, and optionally call `await triggerPublish({ date, cast: 'bots', draftUpdatedAt: draft.updatedAt })` to render & publish immediately via GitHub Actions. `triggerPublish` touches zero Kody D1 storage, reconciles against live GitHub Actions runs before dispatching (so retrying with `draftUpdatedAt` or `reconcileSince` after a transient Kody error will not duplicate a run), and uses bounded retries with pre-retry reconciliation.
4. If publishing locally via `pod publish`, call `await recordEpisode({ date, slug, title, mainStory, headlinesCovered, botsCredited, hostTeam, durationSec })`.

## Edge Cases

- All exports reject unknown keys at runtime.
- Re-submitting for the same `(date, bot)` updates in place rather than creating duplicates.
- `listHistory` uses `readOnlyPackageStorage()` and safely returns empty arrays before the first write.
