const KODY_API = 'https://api.kody.codes';
const TRANSIENT_STATUSES = new Set([408, 429, 500, 502, 503, 504]);
const TRANSIENT_MESSAGE = /D1_ERROR|overloaded|Too many resources|SQLITE_BUSY|database is locked|timeout|timed out|ECONNRESET|ETIMEDOUT|fetch failed/i;

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function todayLondonDate(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/London',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const byType = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  return `${byType.year}-${byType.month}-${byType.day}`;
}

export function isTransientKodyError(error) {
  if (!error) return false;
  if (error.transient === true) return true;
  if (typeof error.status === 'number' && TRANSIENT_STATUSES.has(error.status)) return true;
  return TRANSIENT_MESSAGE.test(String(error.message ?? error));
}

async function storageQuery({
  packageId,
  token,
  query,
  params = [],
  writable = false,
  fetcher = fetch,
  sleep = defaultSleep,
  maxAttempts = 3,
  baseDelayMs = 500,
}) {
  const storageId = `package:${packageId}`;
  const url = `${KODY_API}/v1/storage/${encodeURIComponent(storageId)}/query`;

  let lastError;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const res = await fetcher(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ query, params, writable }),
        signal: AbortSignal.timeout(30_000),
      });
      const text = await res.text();
      let body = null;
      try {
        body = text ? JSON.parse(text) : null;
      } catch {
        body = null;
      }
      if (!res.ok) {
        const message = body?.error?.message ?? `Kody storage query failed (HTTP ${res.status}).`;
        const err = new Error(message);
        err.status = res.status;
        err.transient = TRANSIENT_STATUSES.has(res.status) || TRANSIENT_MESSAGE.test(message);
        throw err;
      }
      if (body?.error?.message) {
        const err = new Error(body.error.message);
        err.transient = TRANSIENT_MESSAGE.test(body.error.message);
        throw err;
      }
      return body?.rows ?? body?.result?.rows ?? [];
    } catch (error) {
      lastError = error;
      if (!isTransientKodyError(error) || attempt === maxAttempts) {
        throw error;
      }
      await sleep(Math.min(baseDelayMs * (2 ** (attempt - 1)), 5_000));
    }
  }
  throw lastError;
}

export async function fetchKodyInbox({
  packageId,
  token,
  date = todayLondonDate(),
  historyDays = 14,
  fetcher = fetch,
  sleep = defaultSleep,
  maxAttempts = 3,
  baseDelayMs = 500,
}) {
  const queryOpts = { packageId, token, fetcher, sleep, maxAttempts, baseDelayMs };
  const [drops, episodes, drafts] = await Promise.all([
    storageQuery({
      ...queryOpts,
      query: 'SELECT date, bot, status, payload_json, updated_at FROM briefings WHERE date = ? ORDER BY bot ASC',
      params: [date],
    }),
    storageQuery({
      ...queryOpts,
      query: 'SELECT date, slug, title, main_story, headlines_json, bots_json, host_team, duration_sec, published_at FROM episodes ORDER BY date DESC LIMIT ?',
      params: [historyDays],
    }),
    storageQuery({
      ...queryOpts,
      query: 'SELECT date, author_bot, payload_json, updated_at FROM drafts WHERE date = ? LIMIT 1',
      params: [date],
    }).catch((err) => {
      // Only treat a missing legacy drafts table as empty; never mask D1 overload or transient errors as no_draft.
      if (/no such table/i.test(String(err?.message ?? ''))) return [];
      throw err;
    }),
  ]);

  const briefings = drops.map((row) => ({
    ...JSON.parse(row.payload_json),
    updatedAt: row.updated_at,
  }));
  const contributingBots = briefings
    .filter((b) => b.status === 'ready' && ((b.headlines?.length ?? 0) > 0 || b.deepDive || b.wildCard || b.rawNotes))
    .map((b) => b.bot);

  const recentEpisodes = episodes.map((row) => ({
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

  const draftRow = drafts[0];
  const draft = draftRow
    ? { ...JSON.parse(draftRow.payload_json), authorBot: draftRow.author_bot, updatedAt: draftRow.updated_at }
    : null;

  return { date, briefings, contributingBots, recentEpisodes, draft };
}

export async function recordKodyEpisode({
  packageId,
  token,
  date = todayLondonDate(),
  slug,
  title,
  mainStory,
  headlinesCovered = [],
  botsCredited = [],
  hostTeam = 'uk',
  durationSec = null,
  fetcher = fetch,
  sleep = defaultSleep,
  maxAttempts = 3,
  baseDelayMs = 500,
}) {
  const publishedAt = new Date().toISOString();
  await storageQuery({
    packageId,
    token,
    fetcher,
    sleep,
    maxAttempts,
    baseDelayMs,
    writable: true,
    query: `INSERT INTO episodes (date, slug, title, main_story, headlines_json, bots_json, host_team, duration_sec, published_at)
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
    params: [
      date,
      slug,
      title,
      mainStory,
      JSON.stringify(headlinesCovered),
      JSON.stringify(botsCredited),
      hostTeam,
      durationSec,
      publishedAt,
    ],
  });
  return { ok: true, date, slug, title, hostTeam, publishedAt };
}
