import { readOnlyPackageStorage } from 'kody:runtime';
import { assertAllowedKeys, assertPlainObject } from './schema.js';

/**
 * Read-only view of recent daily briefing dates and aired Infoxicator Daily Show episodes.
 * Safe for dashboards, inspection, or checking which bots have already posted today.
 *
 * @param opts - Optional `{ limit?: 1-100 (default 20) }`. Unknown keys are rejected.
 * @returns `{ briefingDates, episodes }`.
 * @example
 * import listHistory from 'kody:@rubencasas/podcast-inbox/list-history'
 * const overview = await listHistory({ limit: 10 })
 */
export default async function listHistory(opts = {}) {
  assertPlainObject(opts, 'opts');
  assertAllowedKeys(opts, ['limit'], 'opts');
  const limit = opts.limit ?? 20;
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
    throw new Error('limit must be an integer from 1 to 100.');
  }

  const bucket = readOnlyPackageStorage();
  let briefingDates = [];
  let episodes = [];
  try {
    const b = await bucket.sql(
      'SELECT date, bot, status, updated_at FROM briefings ORDER BY date DESC, bot ASC LIMIT ?',
      [limit * 3],
    );
    briefingDates = b.rows ?? [];
  } catch {
    briefingDates = [];
  }
  try {
    const e = await bucket.sql(
      'SELECT date, slug, title, main_story, host_team, duration_sec, published_at FROM episodes ORDER BY date DESC LIMIT ?',
      [limit],
    );
    episodes = e.rows ?? [];
  } catch {
    episodes = [];
  }
  return { briefingDates, episodes };
}
