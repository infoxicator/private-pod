import { packageStorage } from 'kody:runtime';
import { assertAllowedKeys, assertPlainObject, ensureSchema, validateDate } from './schema.js';

/**
 * Read all bot briefings for a given date plus recent episode history (for deduplication and host rotation).
 * Call this from the Infoxicator Daily Show podcast editor before drafting today's episode.
 *
 * @param opts - Optional `{ date?: 'YYYY-MM-DD', historyDays?: 1-30 (default 14) }`. Unknown keys are rejected.
 * @returns `{ date, briefings, contributingBots, recentEpisodes, suggestedHostTeam }`.
 * @example
 * import getBriefings from 'kody:@rubencasas/podcast-inbox/get-briefings'
 * const bundle = await getBriefings({ date: '2026-12-23' })
 */
export default async function getBriefings(opts = {}) {
  assertPlainObject(opts, 'opts');
  assertAllowedKeys(opts, ['date', 'historyDays'], 'opts');

  const date = validateDate(opts.date);
  const historyDays = opts.historyDays ?? 14;
  if (!Number.isInteger(historyDays) || historyDays < 1 || historyDays > 30) {
    throw new Error('historyDays must be an integer from 1 to 30.');
  }

  const bucket = packageStorage();
  await ensureSchema(bucket);

  const [dropsRes, histRes, draftRes] = await bucket.sqlBatch([
    {
      query: 'SELECT date, bot, status, payload_json, updated_at FROM briefings WHERE date = ? ORDER BY bot ASC',
      params: [date],
    },
    {
      query: 'SELECT date, slug, title, main_story, headlines_json, bots_json, host_team, duration_sec, published_at FROM episodes ORDER BY date DESC LIMIT ?',
      params: [historyDays],
    },
    {
      query: 'SELECT date, author_bot, payload_json, updated_at FROM drafts WHERE date = ? LIMIT 1',
      params: [date],
    },
  ]);

  const briefings = (dropsRes.rows ?? []).map((row) => ({
    ...JSON.parse(row.payload_json),
    updatedAt: row.updated_at,
  }));
  const contributingBots = briefings
    .filter((b) => b.status === 'ready' && ((b.headlines?.length ?? 0) > 0 || b.deepDive || b.wildCard || b.rawNotes))
    .map((b) => b.bot);

  const recentEpisodes = (histRes.rows ?? []).map((row) => ({
    date: row.date,
    slug: row.slug,
    title: row.title,
    mainStory: row.main_story,
    headlinesCovered: JSON.parse(row.headlines_json),
    botsCredited: JSON.parse(row.bots_json),
    hostTeam: row.host_team,
    durationSec: row.duration_sec,
    publishedAt: row.published_at,
  }));

  const draftRow = (draftRes.rows ?? [])[0];
  const draft = draftRow
    ? { ...JSON.parse(draftRow.payload_json), authorBot: draftRow.author_bot, updatedAt: draftRow.updated_at }
    : null;

  return {
    date,
    briefings,
    contributingBots,
    recentEpisodes,
    draft,
    suggestedHostTeam: 'uk',
  };
}
