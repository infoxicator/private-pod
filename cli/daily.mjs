import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { root } from './config.mjs';
import { loadSegments, parseCast } from './segments.mjs';
import { renderEpisode } from './render.mjs';

const SCREENPLAY_SCHEMA = {
  type: 'OBJECT',
  required: ['title', 'summary', 'mainStory', 'headlinesCovered', 'botsCredited', 'notesMd', 'links', 'segments'],
  properties: {
    title: { type: 'STRING', description: 'Punchy, unnumbered episode title (no episode numbers).' },
    summary: { type: 'STRING', description: '1-2 sentence listener summary for Apple Podcasts.' },
    mainStory: { type: 'STRING', description: 'Short label of the deep dive topic for history deduplication.' },
    headlinesCovered: { type: 'ARRAY', items: { type: 'STRING' } },
    botsCredited: { type: 'ARRAY', items: { type: 'STRING' } },
    notesMd: {
      type: 'STRING',
      description: 'Clean Markdown show notes with concise bullets under Your Day & Radar, Hits & Headlines, and Deep Dive. Do not write timestamps; pod publish appends them.',
    },
    links: {
      type: 'ARRAY',
      description: 'Every interesting tweet, thread, release, local post, tool, or article worth checking out after listening.',
      items: {
        type: 'OBJECT',
        required: ['label', 'url'],
        properties: {
          category: { type: 'STRING', description: 'e.g. Your Day & Local, Tweets & Threads, Docs & Releases' },
          label: { type: 'STRING', description: 'Short readable link title.' },
          url: { type: 'STRING', description: 'Absolute https:// URL from the source briefings.' },
          note: { type: 'STRING', description: 'Optional 1-line context on why it is worth checking out.' },
        },
      },
    },
    segments: {
      type: 'ARRAY',
      minItems: 4,
      maxItems: 7,
      items: {
        type: 'OBJECT',
        required: ['filename', 'role', 'chapter', 'script'],
        properties: {
          filename: { type: 'STRING', description: 'Numbered filename like 01-cold-open.txt, 02-hook.txt, 03-your-day.txt, 04-headlines.txt, 05-deep-dive.txt, 06-outro.txt.' },
          role: { type: 'STRING', enum: ['cold-open', 'hook', 'chapter', 'outro'] },
          chapter: { type: 'STRING', description: 'Listener-facing chapter title, or "none" for hook and outro.' },
          speakers: { type: 'STRING', description: 'Optional explicit speaker override (max 2 speakers). Usually omitted because Sophie, Claire, and Mark auto-resolve.' },
          script: { type: 'STRING', description: 'Spoken dialogue lines formatted as "Speaker [cue]: text" (at most 2 speakers per segment!) with short 2x-friendly sentences and zero URLs/paths/flags.' },
        },
      },
    },
  },
};

export function formatShowNotes(notesMd, links = []) {
  const base = String(notesMd ?? '').trim();
  const validLinks = [];
  const seen = new Set();
  for (const item of links ?? []) {
    if (!item || typeof item.url !== 'string') continue;
    let parsed;
    try {
      parsed = new URL(item.url.trim());
    } catch {
      continue;
    }
    if (!['https:', 'http:'].includes(parsed.protocol)) continue;
    const href = parsed.toString();
    if (seen.has(href)) continue;
    seen.add(href);
    validLinks.push({
      category: typeof item.category === 'string' && item.category.trim() ? item.category.trim() : 'Worth Checking Out',
      label: typeof item.label === 'string' && item.label.trim() ? item.label.trim() : parsed.hostname,
      url: href,
      note: typeof item.note === 'string' && item.note.trim() ? item.note.trim() : '',
    });
  }
  if (!validLinks.length || /##\s+Links\b/i.test(base)) return base;

  const grouped = new Map();
  for (const link of validLinks) {
    if (!grouped.has(link.category)) grouped.set(link.category, []);
    grouped.get(link.category).push(link);
  }
  const sections = ['## Links & Things to Check Out'];
  for (const [category, items] of grouped.entries()) {
    if (grouped.size > 1) sections.push(`### ${category}`);
    for (const item of items) {
      const suffix = item.note ? ` — ${item.note}` : '';
      sections.push(`- [${item.label}](${item.url})${suffix}`);
    }
  }
  return [base, sections.join('\n')].filter(Boolean).join('\n\n');
}

function collectFallbackLinks(briefings = []) {
  const links = [];
  for (const b of briefings) {
    for (const h of b.headlines ?? []) {
      if (h.sourceUrl) {
        const isTweet = /x\.com|twitter\.com/i.test(h.sourceUrl);
        const isLocal = b.bot === 'muse' || /facebook\.com/i.test(h.sourceUrl);
        links.push({
          category: isLocal ? 'Your Day & Local' : isTweet ? 'Tweets & Threads' : 'Docs & Releases',
          label: h.headline,
          url: h.sourceUrl,
          note: h.whyItMatters ?? '',
        });
      }
    }
    if (b.deepDive?.sources?.length) {
      for (const url of b.deepDive.sources) {
        links.push({
          category: /x\.com|twitter\.com/i.test(url) ? 'Tweets & Threads' : 'Deep Dive Sources',
          label: b.deepDive.topic,
          url,
          note: '',
        });
      }
    }
    if (typeof b.wildCard === 'string') {
      const match = /https?:\/\/[^\s)]+/i.exec(b.wildCard);
      if (match) {
        links.push({
          category: 'Tweets & Threads',
          label: 'Wild Card',
          url: match[0],
          note: b.wildCard.replace(match[0], '').replace(/\(\s*\)/g, '').trim().slice(0, 140),
        });
      }
    }
  }
  return links;
}

export async function generateDailyScreenplay({ bundle, cast, botVoices, config, model, apiKey, fetcher = fetch }) {
  const showBible = await readFile(join(root, 'shows', 'daily', 'format.md'), 'utf8');
  const showTitle = config?.title ?? 'Private Daily Show';
  const listener = config?.author ?? 'the listener';
  const speakerNames = Object.keys(cast);
  const [lead, cohost] = speakerNames;
  const useThreeBotCast = Boolean(botVoices && Object.hasOwn(botVoices, 'Sophie') && Object.hasOwn(botVoices, 'Claire') && Object.hasOwn(botVoices, 'Mark'));

  const castDirection = useThreeBotCast
    ? [
      '- Use the 3-host ensemble cast with real human on-air names (strictly AT MOST 2 speakers inside any single segment file!):',
      '  * Sophie (Lead Anchor, bright modern British female — powered by Dot): runs the whole show — solo on 01-cold-open.txt and 02-hook.txt, anchors every segment, and delivers the outro sign-off in 06-outro.txt.',
      '  * Claire (Local & Personal Radar Correspondent, warm lively Irish female — powered by Muse): joins Sophie in 03-your-day.txt for personal day-planning radar, local weather/community alerts, and Muse\'s drops as defined in the Show Bible (and joins 05-deep-dive.txt if Muse pitched the deep dive).',
      '  * Mark (X/Twitter & Tech/AI News Desk, sharp energetic American male — powered by Grok): joins Sophie in 04-headlines.txt for X/Twitter trends, AI/MCP/dev headlines, and wild cards, plus 05-deep-dive.txt for tech/AI deep dives.',
      '- NEVER use raw bot names (Dot, Muse, Grok, FoxDot, FoxGrok, MuseBot) as speaker labels or mid-show names. Only credit the bots cleanly in the 06-outro.txt sign-off (e.g. "I\'m Sophie, powered by Dot — with today\'s briefings from Claire, powered by Muse, and Mark, powered by Grok.").',
      '- NEVER put all 3 speakers (Sophie, Claire, and Mark) inside the same segment file — Gemini TTS allows at most 2 speakers per segment.',
    ]
    : [`- Today's host duo: Lead = ${lead}, Co-host = ${cohost ?? lead}. Use ONLY those exact speaker names.`];

  const prompt = [
    `You are the Executive Editor of ${showTitle} for ${listener}.`,
    'Follow the Show Bible below strictly, especially:',
    '- Lead with the listener\'s personal day-planning items (Your Day & Radar) whenever present in the bot drops.',
    '- Keep the Deep Dive tight (~220-270 words, ~1.5 minutes at 1x).',
    '- Write for crisp, effortless 2x playback speed (short 8-16 word sentences, clean period/em-dash beats, zero tangled clauses, upbeat warm chemistry, never [dry]).',
    '- Total spoken words across all segments: ~720-920 words (~5-6 minutes at 1x).',
    ...castDirection,
    '- Never read URLs, file paths, CLI flags, or commit hashes aloud in dialogue.',
    '- Populate the `links` array with every interesting tweet, thread, local post, release, or article from the briefings so the listener can tap them in show notes after listening.',
    '- Ground every fact strictly in the briefings below; never fabricate stats or news; never repeat stories from recentEpisodes.',
    '',
    '=== SHOW BIBLE ===',
    showBible,
    '',
    '=== KODY BRIEFINGS & HISTORY FOR TODAY ===',
    JSON.stringify({
      date: bundle.date,
      contributingBots: bundle.contributingBots,
      briefings: bundle.briefings,
      recentEpisodes: bundle.recentEpisodes,
    }, null, 2),
  ].join('\n');

  const res = await fetcher(
    `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        generationConfig: {
          responseMimeType: 'application/json',
          responseSchema: SCREENPLAY_SCHEMA,
          temperature: 0.6,
        },
      }),
      signal: AbortSignal.timeout(180_000),
    },
  );
  if (!res.ok) {
    await res.body?.cancel();
    throw new Error(`Editor model ${model} returned HTTP ${res.status}.`);
  }
  const data = await res.json();
  const text = data.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('').trim();
  if (!text) throw new Error(`Editor model ${model} returned empty screenplay JSON.`);
  const screenplay = JSON.parse(text);
  const mergedLinks = screenplay.links?.length ? screenplay.links : collectFallbackLinks(bundle.briefings);
  screenplay.notesMd = formatShowNotes(screenplay.notesMd, mergedLinks);
  return screenplay;
}

export function normalizeDraft(draft, bundle) {
  const mergedLinks = draft.links?.length ? draft.links : collectFallbackLinks(bundle.briefings);
  return {
    title: draft.title,
    summary: draft.summary ?? '',
    mainStory: draft.mainStory ?? draft.title,
    headlinesCovered: draft.headlinesCovered ?? [],
    botsCredited: draft.botsCredited?.length ? draft.botsCredited : bundle.contributingBots,
    notesMd: formatShowNotes(draft.notesMd ?? '', mergedLinks),
    links: mergedLinks,
    cast: draft.cast,
    segments: draft.segments,
    source: `draft:${draft.authorBot ?? 'bot'}`,
  };
}

export async function renderDailyScreenplay({ screenplay, config, castSpec, apiKey, musicConfig, outDir, mockTts = false }) {
  const workDir = outDir ?? await mkdtemp(join(tmpdir(), 'infoxicator-daily-'));
  const cleanup = !outDir;
  try {
    const resolvedCast = parseCast(castSpec);
    const segDir = join(workDir, 'segments');
    await writeFile(join(workDir, 'notes.md'), screenplay.notesMd);
    await import('node:fs/promises').then(({ mkdir }) => mkdir(segDir, { recursive: true }));

    const segmentFiles = [];
    for (const [idx, seg] of screenplay.segments.entries()) {
      const num = String(idx + 1).padStart(2, '0');
      const rawName = (seg.filename ?? `${num}-${seg.role ?? 'chapter'}.txt`).replace(/[^a-zA-Z0-9._-]/g, '-');
      const filename = /^\d+[-_]/.test(rawName) ? rawName : `${num}-${rawName}`;
      const finalName = filename.endsWith('.txt') ? filename : `${filename}.txt`;
      const headers = [
        `# chapter: ${seg.chapter ?? 'none'}`,
        `# role: ${seg.role ?? 'chapter'}`,
      ];
      if (seg.speakers) headers.push(`# speakers: ${seg.speakers}`);
      if (seg.style) headers.push(`# style: ${seg.style}`);
      const content = `${headers.join('\n')}\n\n${seg.script.trim()}\n`;
      const filePath = join(segDir, finalName);
      await writeFile(filePath, content);
      segmentFiles.push(filePath);
    }

    const chapters = await loadSegments(segmentFiles, {
      cast: resolvedCast,
      voiceBook: config.botVoices,
      style: config.style,
    });
    const outAudio = join(workDir, 'episode.mp3');
    const outChapters = join(workDir, 'episode.chapters.json');
    const rendered = await renderEpisode(chapters, {
      title: screenplay.title,
      backend: mockTts ? 'mock' : 'gemini',
      model: process.env.POD_TTS_MODEL ?? config.ttsModel,
      apiKey: mockTts ? undefined : apiKey,
      pauseMs: 800,
      music: musicConfig,
      forceMusic: Boolean(musicConfig),
      pronunciations: config.pronunciations,
      out: outAudio,
      chaptersOut: outChapters,
    });

    return { workDir, cleanup, notesPath: join(workDir, 'notes.md'), rendered };
  } catch (error) {
    if (cleanup) await rm(workDir, { recursive: true, force: true });
    throw error;
  }
}

/**
 * Authoritative R2 + Kody reconciliation before TTS rendering.
 * Prevents duplicate episodes and wasted TTS if a prior run published to R2
 * but failed to record history in Kody (for example during a D1 overload).
 */
export async function reconcilePublishedDaily({
  date,
  slug,
  bundle,
  kodyExisting,
  r2Episodes,
  force = false,
  local = false,
  hostTeam = 'bots',
  recordKody,
}) {
  const r2Existing = (r2Episodes ?? []).find((ep) => ep.slug === slug);
  if (!r2Existing) {
    const draftIsNewer = Boolean(
      kodyExisting && bundle.draft && Date.parse(bundle.draft.updatedAt) > Date.parse(kodyExisting.publishedAt),
    );
    return { skip: false, draftIsNewer };
  }

  const draftNewerThanR2 = Boolean(
    bundle.draft && Date.parse(bundle.draft.updatedAt) > Date.parse(r2Existing.date),
  );
  if (!force && !draftNewerThanR2) {
    let reconciledKody = false;
    if (!local && recordKody && (!kodyExisting || Date.parse(r2Existing.date) > Date.parse(kodyExisting.publishedAt))) {
      const screenplayMeta = bundle.draft ? normalizeDraft(bundle.draft, bundle) : null;
      await recordKody({
        date,
        slug,
        title: screenplayMeta?.title ?? r2Existing.title,
        mainStory: screenplayMeta?.mainStory ?? r2Existing.title,
        headlinesCovered: screenplayMeta?.headlinesCovered ?? [],
        botsCredited: screenplayMeta?.botsCredited ?? [],
        hostTeam,
        durationSec: r2Existing.duration,
      });
      reconciledKody = true;
    }
    return {
      skip: true,
      result: { skipped: true, reason: 'already_published', source: 'r2', reconciledKody, date, slug },
      draftIsNewer: false,
    };
  }
  return { skip: false, draftIsNewer: draftNewerThanR2 };
}
