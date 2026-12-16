# Briefing sources

Each bot can provide an adapter with an `id` and an async `collect({ date, timeZone, signal })` function. The result is an ordered array of `{ title, text, url? }` items. Dates use `YYYY-MM-DD` in the briefing timezone, which defaults to Europe/London.

Pass the adapters to `collectBriefings` in [sources.mjs](sources.mjs). The helper collects in parallel, retains source order, and reports a failed source separately from a successful empty result. Credentials belong in each adapter's runtime configuration.

Once Grok Bot, Muse and ChatGPT Dot outputs are available, each adapter can translate its export or API into this shape. The editorial step can then select briefings, write numbered chapter scripts and Markdown notes, and hand them to `pod render` and `pod publish`. Use a date-specific slug when wiring up a recurring briefing so the same date can be retried without creating a duplicate.
