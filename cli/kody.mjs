const KODY_API = 'https://api.kody.codes';

export function todayLondonDate() {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/London',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  const byType = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  return `${byType.year}-${byType.month}-${byType.day}`;
}

async function storageQuery({ packageId, token, query, params = [], writable = false }) {
  const storageId = `package:${packageId}`;
  const res = await fetch(`${KODY_API}/v1/storage/${encodeURIComponent(storageId)}/query`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ query, params, writable }),
    signal: AbortSignal.timeout(30_000),
  });
  const body = await res.json();
  if (!res.ok) {
    throw new Error(body?.error?.message ?? `Kody storage query failed (HTTP ${res.status}).`);
  }
  return body.rows ?? body.result?.rows ?? [];
}

export async function fetchKodyInbox({ packageId, token, date = todayLondonDate(), historyDays = 14 }) {
  const [drops, episodes, drafts] = await Promise.all([
    storageQuery({
      packageId,
      token,
      query: 'SELECT date, bot, status, payload_json, updated_at FROM briefings WHERE date = ? ORDER BY bot ASC',
      params: [date],
    }),
    storageQuery({
      packageId,
      token,
      query: 'SELECT date, slug, title, main_story, headlines_json, bots_json, host_team, duration_sec, published_at FROM episodes ORDER BY date DESC LIMIT ?',
      params: [historyDays],
    }),
    storageQuery({
      packageId,
      token,
      query: 'SELECT date, author_bot, payload_json, updated_at FROM drafts WHERE date = ? LIMIT 1',
      params: [date],
    }).catch(() => []),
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
}) {
  const publishedAt = new Date().toISOString();
  await storageQuery({
    packageId,
    token,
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
