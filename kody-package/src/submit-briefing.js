import { packageStorage } from 'kody:runtime';
import { assertAllowedKeys, assertPlainObject, ensureSchema, validateBot, validateDate } from './schema.js';

function validateHeadline(item, idx) {
  assertPlainObject(item, `headlines[${idx}]`);
  assertAllowedKeys(item, ['headline', 'summary', 'whyItMatters', 'sourceUrl', 'urgency'], `headlines[${idx}]`);
  if (typeof item.headline !== 'string' || !item.headline.trim()) {
    throw new Error(`headlines[${idx}].headline must be a non-empty string.`);
  }
  if (typeof item.summary !== 'string' || !item.summary.trim()) {
    throw new Error(`headlines[${idx}].summary must be a non-empty string.`);
  }
  return {
    headline: item.headline.trim(),
    summary: item.summary.trim(),
    whyItMatters: typeof item.whyItMatters === 'string' ? item.whyItMatters.trim() : undefined,
    sourceUrl: typeof item.sourceUrl === 'string' ? item.sourceUrl.trim() : undefined,
    urgency: typeof item.urgency === 'string' ? item.urgency.trim() : undefined,
  };
}

function validateDeepDive(item) {
  if (item == null) return null;
  assertPlainObject(item, 'deepDive');
  assertAllowedKeys(item, ['topic', 'keyFacts', 'angle', 'sources'], 'deepDive');
  if (typeof item.topic !== 'string' || !item.topic.trim()) {
    throw new Error('deepDive.topic must be a non-empty string.');
  }
  const keyFacts = Array.isArray(item.keyFacts)
    ? item.keyFacts.map((f) => String(f).trim()).filter(Boolean)
    : [];
  const sources = Array.isArray(item.sources)
    ? item.sources.map((s) => String(s).trim()).filter(Boolean)
    : [];
  return {
    topic: item.topic.trim(),
    keyFacts,
    angle: typeof item.angle === 'string' ? item.angle.trim() : undefined,
    sources,
  };
}

/**
 * Submit or update a bot's daily briefing contribution in the Infoxicator Daily Show Kody inbox.
 * Call this once per day from Grok Bot (`grok-bot`), Muse (`muse`), or ChatGPT Dot (`chatgpt-dot`).
 * Re-running for the same `{ date, bot }` overwrites cleanly without duplicates.
 *
 * @param input - `{ bot, date?, status?, headlines?, deepDive?, wildCard?, rawNotes? }`. Unknown keys are rejected.
 * @returns `{ ok: true, date, bot, status, headlineCount, hasDeepDive, updatedAt }`.
 * @example
 * import submitBriefing from 'kody:@rubencasas/podcast-inbox/submit-briefing'
 * await submitBriefing({
 *   bot: 'grok-bot',
 *   date: '2026-12-23',
 *   headlines: [{ headline: 'Cloudflare ships cf 1.0', summary: 'Typed Workers CLI release.', whyItMatters: 'Cuts Wrangler config toil.' }],
 *   deepDive: { topic: 'Shared Agent Memory', keyFacts: ['Bots share typed Kody packages'], angle: 'Editorial triage beats raw notifications' },
 *   wildCard: 'A developer turned git logs into a 3-minute morning radio show.'
 * })
 */
export default async function submitBriefing(input) {
  assertPlainObject(input, 'input');
  assertAllowedKeys(input, ['bot', 'date', 'status', 'headlines', 'deepDive', 'wildCard', 'rawNotes'], 'input');

  const bot = validateBot(input.bot);
  const date = validateDate(input.date);
  const status = input.status ?? 'ready';
  if (!['ready', 'no-updates'].includes(status)) {
    throw new Error('status must be "ready" or "no-updates".');
  }
  const headlines = input.headlines == null ? [] : (
    Array.isArray(input.headlines) ? input.headlines.map(validateHeadline) : (() => { throw new Error('headlines must be an array.'); })()
  );
  const deepDive = validateDeepDive(input.deepDive);
  const wildCard = typeof input.wildCard === 'string' ? input.wildCard.trim() : null;
  const rawNotes = typeof input.rawNotes === 'string' ? input.rawNotes.trim() : null;
  const updatedAt = new Date().toISOString();

  const payload = { bot, date, status, headlines, deepDive, wildCard, rawNotes };
  const bucket = packageStorage();
  await ensureSchema(bucket);
  await bucket.sql(
    `INSERT INTO briefings (date, bot, status, payload_json, updated_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (date, bot) DO UPDATE SET
       status = excluded.status,
       payload_json = excluded.payload_json,
       updated_at = excluded.updated_at`,
    [date, bot, status, JSON.stringify(payload), updatedAt],
  );

  return {
    ok: true,
    date,
    bot,
    status,
    headlineCount: headlines.length,
    hasDeepDive: Boolean(deepDive),
    updatedAt,
  };
}
