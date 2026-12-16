/**
 * A source has a unique id and async collect({ date, timeZone, signal }).
 * Return an array of { title, text, url? } in the source's preferred order.
 */
export async function collectBriefings(sources, { date, timeZone = 'Europe/London', signal } = {}) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date ?? '') ||
      new Date(date + 'T00:00:00Z').toJSON()?.slice(0, 10) !== date) {
    throw new Error('A briefing date in YYYY-MM-DD format is required.');
  }
  new Intl.DateTimeFormat('en-GB', { timeZone });
  if (new Set(sources.map(({ id }) => id)).size !== sources.length ||
      sources.some(({ id, collect }) => typeof id !== 'string' || !id || typeof collect !== 'function')) {
    throw new Error('Briefing sources must have unique IDs and a collect function.');
  }
  signal?.throwIfAborted();
  const results = await Promise.allSettled(sources.map(async ({ collect }) => {
    const items = await collect({ date, timeZone, signal });
    if (!Array.isArray(items) || items.some((item) => !item || typeof item.title !== 'string' ||
        typeof item.text !== 'string' || (item.url !== undefined && typeof item.url !== 'string'))) {
      throw new Error('Expected briefing items with a title and text.');
    }
    return items.map(({ title, text, url }) => ({ title, text, ...(url ? { url } : {}) }));
  }));
  signal?.throwIfAborted();
  return results.map((result, index) => ({
    source: sources[index].id,
    ...(result.status === 'fulfilled' ? { status: 'ok', items: result.value } : { status: 'failed', items: [] }),
  }));
}
