import { packageStorage } from 'kody:runtime';
import { assertAllowedKeys, assertPlainObject, ensureSchema, validateBot, validateDate } from './schema.js';

const VALID_ROLES = new Set(['cold-open', 'hook', 'chapter', 'outro']);

function validateLink(item, idx) {
  assertPlainObject(item, `links[${idx}]`);
  assertAllowedKeys(item, ['category', 'label', 'url', 'note'], `links[${idx}]`);
  if (typeof item.label !== 'string' || !item.label.trim()) {
    throw new Error(`links[${idx}].label must be a non-empty string.`);
  }
  if (typeof item.url !== 'string' || !/^https?:\/\//i.test(item.url.trim())) {
    throw new Error(`links[${idx}].url must be an absolute http(s) URL.`);
  }
  return {
    category: typeof item.category === 'string' && item.category.trim() ? item.category.trim() : 'Worth Checking Out',
    label: item.label.trim(),
    url: item.url.trim(),
    note: typeof item.note === 'string' ? item.note.trim() : '',
  };
}

function validateSegment(seg, idx) {
  assertPlainObject(seg, `segments[${idx}]`);
  assertAllowedKeys(seg, ['filename', 'role', 'chapter', 'script', 'speakers', 'style'], `segments[${idx}]`);
  const role = (seg.role ?? 'chapter').toLowerCase();
  if (!VALID_ROLES.has(role)) {
    throw new Error(`segments[${idx}].role must be cold-open, hook, chapter, or outro.`);
  }
  if (typeof seg.script !== 'string' || !seg.script.trim()) {
    throw new Error(`segments[${idx}].script must be a non-empty string.`);
  }
  return {
    filename: typeof seg.filename === 'string' && seg.filename.trim()
      ? seg.filename.trim()
      : `${String(idx + 1).padStart(2, '0')}-${role}.txt`,
    role,
    chapter: typeof seg.chapter === 'string' && seg.chapter.trim()
      ? seg.chapter.trim()
      : (role === 'hook' || role === 'outro' ? 'none' : `Chapter ${idx + 1}`),
    script: seg.script.trim(),
    speakers: typeof seg.speakers === 'string' && seg.speakers.trim() ? seg.speakers.trim() : undefined,
    style: typeof seg.style === 'string' && seg.style.trim() ? seg.style.trim() : undefined,
  };
}

/**
 * Submit a curated, ready-to-render episode draft for the Infoxicator Daily Show.
 * Call this from the chief editor bot (e.g. ChatGPT Dot) after reading all bots' drops with `getBriefings`.
 * When the GitHub Actions daily runner executes `pod daily`, it automatically renders and publishes this exact draft
 * (including the structured show notes and `links` section) instead of regenerating scripts from scratch.
 *
 * @param input - `{ authorBot, date?, title, summary?, mainStory?, headlinesCovered?, botsCredited?, cast?, notesMd?, links?, segments }`. Unknown keys are rejected.
 * @returns `{ ok: true, date, authorBot, title, segmentCount, linkCount, updatedAt }`.
 * @example
 * import submitDraft from 'kody:@rubencasas/podcast-inbox/submit-draft'
 * await submitDraft({
 *   authorBot: 'chatgpt-dot',
 *   date: '2026-12-23',
 *   title: 'Your Day in Seaford, MCP Updates, and the Agent Eval Gap',
 *   summary: 'Your morning radar plus the sharpest tech hits.',
 *   cast: 'bots',
 *   notesMd: '## Your Day & Radar\n- Mild morning in Seaford.',
 *   links: [{ category: 'Tweets & Threads', label: 'Deepnote benchmark thread', url: 'https://x.com/i/trending/2135406727067566123', note: 'Only 6.8% error-free.' }],
 *   segments: [
 *     { role: 'cold-open', chapter: 'Intro', script: 'Sophie [warm]: Morning Ruben! ...' },
 *     { role: 'hook', chapter: 'none', script: 'Sophie [upbeat]: Coming up, Claire has Seaford and Mark has X...' },
 *     { role: 'chapter', chapter: 'Your Day & Radar', script: 'Sophie: Over to you, Claire.\nClaire: Crisp morning in Seaford...' },
 *     { role: 'chapter', chapter: 'Hits & Headlines', script: 'Sophie: Mark, what is moving on X?\nMark: Big agent evals drop...' },
 *     { role: 'outro', chapter: 'none', script: 'Sophie [warm]: I am Sophie, powered by Dot, with Claire powered by Muse and Mark powered by Grok. We will see you tomorrow!' }
 *   ]
 * })
 */
export default async function submitDraft(input) {
  assertPlainObject(input, 'input');
  assertAllowedKeys(
    input,
    ['authorBot', 'date', 'title', 'summary', 'mainStory', 'headlinesCovered', 'botsCredited', 'cast', 'notesMd', 'links', 'segments'],
    'input',
  );

  const authorBot = validateBot(input.authorBot);
  const date = validateDate(input.date);
  if (typeof input.title !== 'string' || !input.title.trim()) {
    throw new Error('title must be a non-empty string.');
  }
  if (!Array.isArray(input.segments) || input.segments.length < 2 || input.segments.length > 8) {
    throw new Error('segments must be an array of 2 to 8 segment objects.');
  }
  const segments = input.segments.map(validateSegment);
  const links = input.links == null ? [] : (
    Array.isArray(input.links) ? input.links.map(validateLink) : (() => { throw new Error('links must be an array.'); })()
  );
  const headlinesCovered = Array.isArray(input.headlinesCovered)
    ? input.headlinesCovered.map((s) => String(s).trim()).filter(Boolean)
    : [];
  const botsCredited = Array.isArray(input.botsCredited)
    ? input.botsCredited.map((s) => String(s).trim()).filter(Boolean)
    : [];
  const updatedAt = new Date().toISOString();

  const payload = {
    authorBot,
    date,
    title: input.title.trim(),
    summary: typeof input.summary === 'string' ? input.summary.trim() : '',
    mainStory: typeof input.mainStory === 'string' && input.mainStory.trim() ? input.mainStory.trim() : input.title.trim(),
    headlinesCovered,
    botsCredited,
    cast: typeof input.cast === 'string' && input.cast.trim() ? input.cast.trim() : undefined,
    notesMd: typeof input.notesMd === 'string' ? input.notesMd.trim() : '',
    links,
    segments,
  };

  const bucket = packageStorage();
  await ensureSchema(bucket);
  await bucket.sql(
    `INSERT INTO drafts (date, author_bot, payload_json, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT (date) DO UPDATE SET
       author_bot = excluded.author_bot,
       payload_json = excluded.payload_json,
       updated_at = excluded.updated_at`,
    [date, authorBot, JSON.stringify(payload), updatedAt],
  );

  return {
    ok: true,
    date,
    authorBot,
    title: payload.title,
    segmentCount: segments.length,
    linkCount: links.length,
    updatedAt,
  };
}
