const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const BOT_RE = /^[a-z0-9][a-z0-9_-]{1,39}$/;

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

export function assertPlainObject(value, label = 'input') {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${label} must be a plain object.`);
  }
}

export function assertAllowedKeys(obj, allowed, label = 'input') {
  const set = new Set(allowed);
  for (const key of Object.keys(obj)) {
    if (!set.has(key)) {
      throw new Error(`Unknown key "${key}" in ${label}. Allowed: ${allowed.join(', ')}.`);
    }
  }
}

export function validateDate(value) {
  const date = value ?? todayLondonDate();
  if (typeof date !== 'string' || !DATE_RE.test(date)) {
    throw new Error('date must be YYYY-MM-DD.');
  }
  return date;
}

export function validateBot(value) {
  if (typeof value !== 'string' || !BOT_RE.test(value.trim().toLowerCase())) {
    throw new Error('bot must be a lowercase slug such as "grok-bot", "muse", or "chatgpt-dot".');
  }
  return value.trim().toLowerCase();
}

export async function ensureSchema(bucket) {
  await bucket.sqlBatch([
    {
      query: `CREATE TABLE IF NOT EXISTS briefings (
        date TEXT NOT NULL,
        bot TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'ready',
        payload_json TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (date, bot)
      )`,
    },
    {
      query: `CREATE TABLE IF NOT EXISTS episodes (
        date TEXT PRIMARY KEY,
        slug TEXT NOT NULL,
        title TEXT NOT NULL,
        main_story TEXT NOT NULL,
        headlines_json TEXT NOT NULL,
        bots_json TEXT NOT NULL,
        host_team TEXT NOT NULL DEFAULT 'uk',
        duration_sec REAL,
        published_at TEXT NOT NULL
      )`,
    },
    {
      query: `CREATE TABLE IF NOT EXISTS drafts (
        date TEXT PRIMARY KEY,
        author_bot TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
    },
  ]);
}
