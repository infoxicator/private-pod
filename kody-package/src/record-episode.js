import { packageStorage } from 'kody:runtime';
import { assertAllowedKeys, assertPlainObject, ensureSchema, validateDate } from './schema.js';

/**
 * Record a published Infoxicator Daily Show episode in Kody history so future runs avoid repeating stories.
 *
 * @param input - `{ date?, slug, title, mainStory, headlinesCovered?, botsCredited?, hostTeam?, durationSec? }`. Unknown keys are rejected.
 * @returns `{ ok: true, date, slug, title, hostTeam, publishedAt }`.
 * @example
 * import recordEpisode from 'kody:@rubencasas/podcast-inbox/record-episode'
 * await recordEpisode({
 *   date: '2026-12-23',
 *   slug: '2026-12-23-daily',
 *   title: 'Shared Agent Memory Takes Off',
 *   mainStory: 'Why shared Kody packages beat raw bot pings',
 *   headlinesCovered: ['Cloudflare cf 1.0'],
 *   botsCredited: ['grok-bot', 'muse', 'chatgpt-dot'],
 *   hostTeam: 'uk',
 *   durationSec: 412
 * })
 */
export default async function recordEpisode(input) {
  assertPlainObject(input, 'input');
  assertAllowedKeys(
    input,
    ['date', 'slug', 'title', 'mainStory', 'headlinesCovered', 'botsCredited', 'hostTeam', 'durationSec'],
    'input',
  );

  const date = validateDate(input.date);
  if (typeof input.slug !== 'string' || !input.slug.trim()) throw new Error('slug must be a non-empty string.');
  if (typeof input.title !== 'string' || !input.title.trim()) throw new Error('title must be a non-empty string.');
  if (typeof input.mainStory !== 'string' || !input.mainStory.trim()) throw new Error('mainStory must be a non-empty string.');

  const headlinesCovered = Array.isArray(input.headlinesCovered)
    ? input.headlinesCovered.map((s) => String(s).trim()).filter(Boolean)
    : [];
  const botsCredited = Array.isArray(input.botsCredited)
    ? input.botsCredited.map((s) => String(s).trim()).filter(Boolean)
    : [];
  const hostTeam = input.hostTeam ?? 'uk';
  if (!['uk', 'us'].includes(hostTeam)) throw new Error('hostTeam must be "uk" or "us".');
  const durationSec = input.durationSec == null ? null : Number(input.durationSec);
  if (durationSec !== null && (!Number.isFinite(durationSec) || durationSec <= 0)) {
    throw new Error('durationSec must be a positive number.');
  }
  const publishedAt = new Date().toISOString();

  const bucket = packageStorage();
  await ensureSchema(bucket);
  await bucket.sql(
    `INSERT INTO episodes (date, slug, title, main_story, headlines_json, bots_json, host_team, duration_sec, published_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (date) DO UPDATE SET
       slug = excluded.slug,
       title = excluded.title,
       main_story = excluded.main_story,
       headlines_json = excluded.headlines_json,
       bots_json = excluded.bots_json,
       host_team = excluded.host_team,
       duration_sec = excluded.duration_sec,
       published_at = excluded.published_at`,
    [
      date,
      input.slug.trim(),
      input.title.trim(),
      input.mainStory.trim(),
      JSON.stringify(headlinesCovered),
      JSON.stringify(botsCredited),
      hostTeam,
      durationSec,
      publishedAt,
    ],
  );

  return { ok: true, date, slug: input.slug.trim(), title: input.title.trim(), hostTeam, publishedAt };
}
