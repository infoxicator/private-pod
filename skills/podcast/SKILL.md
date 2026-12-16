---
name: podcast
description: Turn supplied material or a briefing into a chaptered Infoxicator Private Pod episode using the pod CLI. Use for /podcast requests, episode drafts, rendering, and publishing to the private feed when requested.
---

# Infoxicator Private Pod

1. Find the project with `pod.config.json` and `bin/pod.mjs`. Use `pod` or `node bin/pod.mjs` from that project. Take the topic, duration, desired sources and cast from the request. For an unspecified length, aim for a focused 3–5 minutes.
2. Select the material worth hearing. Draft short conversational turns, read numbers and acronyms naturally, and include concrete examples and transitions. Keep uncertain facts attributed. Write useful Markdown notes with source links.
3. Write one numbered `.txt` file per chapter. Start with `# chapter: A short listener-facing title`. Use lines like `Sam [curious]: How did that work?` and `Marco: Here's what we saw.` The default cast is Sam and Marco. For different voices, put `# speakers: Sam=Charon,Elena=Kore` at the top and use at most two speakers per chapter. Add `# style:` when a chapter needs different direction.
4. Render with `pod render --segments <draft-dir> --out <episode.mp3> --title "<title>"`. Use `--dry-run` to inspect the chapter order and cast without rendering. Use `--mock-tts` for an offline infrastructure check. The renderer writes `<episode>.chapters.json` beside the audio by default.
5. For a publishing request, run `pod publish --title "<title>" --audio <episode.mp3> --chapters <episode.chapters.json> --notes <notes.md>`. Use an explicit date-specific `--slug` for recurring briefings and retain it on retries. Confirm the episode with `pod list`. Use `pod feed-url --copy` if the user wants the subscription link on the clipboard. Keep the private URL out of conversation, notes, and logs.
