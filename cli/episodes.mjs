import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { atomicWrite, json, run } from './system.mjs';
import { episodeKeys, generateFeed } from './feed.mjs';
import { inspectMp3 } from './render.mjs';

export const slugFormat = /^[a-z0-9][a-z0-9_-]{0,99}$/;
const indexKey = 'episodes.json';

export function slugFor(title) {
  return title.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 100).replace(/-$/, '');
}

export function requireSlug(slug) {
  if (!slugFormat.test(slug ?? '')) throw new Error('Use a slug with 1–100 lowercase letters, digits, dashes or underscores, starting with a letter or digit.');
  return slug;
}

function chapterData(value, duration) {
  if (!Array.isArray(value) || value.some((chapter, index) =>
    !chapter || typeof chapter.title !== 'string' || !chapter.title.trim() ||
    typeof chapter.startTime !== 'number' || !Number.isFinite(chapter.startTime) ||
    chapter.startTime < 0 || chapter.startTime >= duration ||
    (index > 0 && chapter.startTime <= value[index - 1].startTime))) {
    throw new Error('Chapters must have titles and strictly increasing start times within the audio.');
  }
  return value.map(({ title, startTime }) => ({ title, startTime }));
}

function mediaSlugs(episode) {
  return [episode.mediaSlug ?? episode.slug, ...(episode.retainedMediaSlugs ?? [])];
}

function revisionSlug(slug, mediaHash) {
  // A fresh immutable object key avoids stale/corrupt audio and chapter caches.
  return 'rev-' + createHash('sha256').update(JSON.stringify([slug, mediaHash])).digest('hex');
}

function decodeIndex(source) {
  if (source === null) return { episodes: [], pendingDeletes: [] };
  const { episodes, pendingDeletes } = JSON.parse(source);
  if (!Array.isArray(episodes) || !Array.isArray(pendingDeletes) ||
    pendingDeletes.some((slug) => typeof slug !== 'string' || !slugFormat.test(slug)) ||
    episodes.some((episode) => !episode || !slugFormat.test(episode.slug) ||
      typeof episode.title !== 'string' || typeof episode.date !== 'string' ||
      (episode.mediaSlug !== undefined && (typeof episode.mediaSlug !== 'string' || !slugFormat.test(episode.mediaSlug))) ||
      (episode.retainedMediaSlugs !== undefined && (!Array.isArray(episode.retainedMediaSlugs) ||
        episode.retainedMediaSlugs.some((slug) => typeof slug !== 'string' || !slugFormat.test(slug)))) ||
      !Number.isFinite(Date.parse(episode.date)) ||
      !Number.isSafeInteger(episode.size) || episode.size <= 0 ||
      !Number.isFinite(episode.duration) || episode.duration <= 0)) {
    throw new Error('Invalid episodes.json in the selected storage.');
  }
  for (const episode of episodes) chapterData(episode.chapters, episode.duration);
  const logical = new Set(episodes.map(({ slug }) => slug));
  const media = episodes.flatMap(mediaSlugs);
  const active = new Set(media);
  if (logical.size !== episodes.length || active.size !== media.length ||
      pendingDeletes.some((slug) => active.has(slug) || logical.has(slug))) {
    throw new Error('Conflicting slugs in episodes.json.');
  }
  return { episodes, pendingDeletes };
}

async function notesText(notes = '') {
  if (!notes) return '';
  try {
    return await readFile(resolve(notes), 'utf8');
  } catch (error) {
    if (['ENOENT', 'ENAMETOOLONG', 'ENOTDIR', 'EISDIR'].includes(error.code)) return notes;
    throw error;
  }
}

async function hashAudio(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

export async function prepareEpisode(flags) {
  const title = flags.title?.trim();
  if (!title || !flags.audio) throw new Error('pod publish requires --title and --audio.');
  const slug = requireSlug(flags.slug ?? slugFor(title));
  const audio = resolve(flags.audio);
  const { duration, size, chapters: embedded } = await inspectMp3(audio);
  if (size > 300 * 1024 * 1024) throw new Error('Wrangler supports uploading MP3s up to 300 MiB.');
  const date = flags.date === undefined ? undefined : new Date(flags.date);
  if (date && !Number.isFinite(date.valueOf())) throw new Error('Use an ISO 8601 publication date.');
  const [notes, audioHash, inputChapters] = await Promise.all([
    notesText(flags.notes), hashAudio(audio),
    flags.chapters
      ? readFile(resolve(flags.chapters), 'utf8').then((source) => JSON.parse(source).chapters)
      : embedded.map(({ start_time, tags }) => ({ startTime: Number(start_time), title: tags?.title })),
  ]);
  const chapters = chapterData(inputChapters, duration);
  const chapterJson = json({ version: '1.2.0', chapters });
  const mediaHash = createHash('sha256').update(audioHash).update(chapterJson).digest('hex');
  return {
    audio, chapterJson,
    entry: { slug, title, duration, size, chapters, notes, summary: flags.summary ?? '', mediaHash,
      ...(date ? { date: date.toISOString() } : {}) },
  };
}

export function library(storage, cache) {
  async function load(cached = false) {
    const source = cached ? await readFile(cache, 'utf8') : await storage.get(indexKey);
    const index = decodeIndex(source);
    if (!cached) await atomicWrite(cache, json(index));
    return index;
  }

  async function save(index) {
    const data = json(index);
    await storage.put(indexKey, data, 'application/json; charset=utf-8');
    await atomicWrite(cache, data);
  }

  async function refresh(config, prefix, index) {
    await storage.put('feed.xml', generateFeed(config, index.episodes, prefix), 'application/rss+xml; charset=utf-8');
    if (!index.pendingDeletes.length) return;
    for (const slug of index.pendingDeletes) {
      const keys = episodeKeys(slug);
      await storage.delete(keys.audio);
      await storage.delete(keys.chapters);
    }
    index.pendingDeletes = [];
    await save(index);
  }

  return {
    load,
    async publish(config, prefix, { audio, chapterJson, entry }, { replaceMedia = false } = {}) {
      const index = await load();
      if (index.pendingDeletes.length) await refresh(config, prefix, index);
      const existing = index.episodes.find(({ slug }) => slug === entry.slug);
      const changed = Boolean(existing && existing.mediaHash !== entry.mediaHash);
      if (changed && existing.mediaHash !== undefined && !replaceMedia) {
        throw new Error(`Slug "${entry.slug}" already has different media. Choose a new slug or delete the existing episode first.`);
      }

      const replacing = changed && replaceMedia;
      const previousMediaSlug = existing?.mediaSlug ?? entry.slug;
      const mediaSlug = replacing ? revisionSlug(entry.slug, entry.mediaHash) : previousMediaSlug;
      const retained = new Set(existing?.retainedMediaSlugs ?? []);
      if (replacing) retained.add(previousMediaSlug);
      retained.delete(mediaSlug);
      const otherMedia = new Set(index.episodes.filter(({ slug }) => slug !== entry.slug).flatMap(mediaSlugs));
      if (otherMedia.has(mediaSlug)) throw new Error('Episode media key conflicts with another episode.');

      const keys = episodeKeys(mediaSlug);
      // Upload all new assets before the index/feed points at them. Existing
      // enclosures stay available if an upload or feed refresh fails, and for
      // clients still using the earlier feed. The logical slug/GUID never changes.
      if (!existing || existing.mediaHash === undefined || replacing) {
        await storage.put(keys.audio, audio, 'audio/mpeg', true);
        if (entry.chapters.length) await storage.put(keys.chapters, chapterJson, 'application/json+chapters; charset=utf-8');
      }
      const episode = {
        ...entry,
        ...(mediaSlug !== entry.slug ? { mediaSlug } : {}),
        ...(retained.size ? { retainedMediaSlugs: [...retained] } : {}),
        date: entry.date ?? existing?.date ?? new Date().toISOString(),
      };
      index.episodes = [...index.episodes.filter(({ slug }) => slug !== entry.slug), episode];
      await save(index);
      await refresh(config, prefix, index);
      return episode;
    },
    async delete(config, prefix, slug) {
      const index = await load();
      const previous = index.episodes.find((episode) => episode.slug === slug);
      const removed = Boolean(previous);
      if (previous) {
        index.episodes = index.episodes.filter((episode) => episode.slug !== slug);
        index.pendingDeletes.push(...mediaSlugs(previous));
        await save(index);
      }
      await refresh(config, prefix, index);
      return removed;
    },
    async setCover(config, prefix, path) {
      const index = await load();
      const temporary = await mkdtemp(join(tmpdir(), 'infoxicator-cover-'));
      try {
        const cover = join(temporary, 'cover.jpg');
        await run('ffmpeg', ['-nostdin', '-v', 'error', '-i', resolve(path), '-map', '0:v:0',
          '-vf', 'crop=min(iw\\,ih):min(iw\\,ih),scale=1400:1400:flags=lanczos,setsar=1,format=yuvj420p',
          '-frames:v', '1', '-q:v', '2', '-update', '1', cover]);
        await storage.put('cover.jpg', cover, 'image/jpeg', true);
        await refresh(config, prefix, index);
      } finally {
        await rm(temporary, { recursive: true, force: true });
      }
    },
    async refresh(config, prefix) {
      await refresh(config, prefix, await load());
    },
  };
}
