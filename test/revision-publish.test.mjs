import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { library } from '../cli/episodes.mjs';
import { episodeKeys } from '../cli/feed.mjs';

const config = { title: 'Private test', website: 'https://example.test', description: 'test', language: 'en', author: 'Test' };
const prefix = 'https://example.test/private';
const slug = '2026-12-22-daily';
const makeEpisode = (hash, title = 'Original', chapters = [{ title: 'Intro', startTime: 0 }]) => ({
  audio: 'audio-' + hash,
  chapterJson: JSON.stringify({ version: '1.2.0', chapters }),
  entry: { slug, title, size: 100, duration: 60, chapters, notes: '', summary: '', mediaHash: hash },
});
async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'pod-revision-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const objects = new Map(), writes = [], deletes = [];
  let fail = () => false;
  const storage = {
    async get(key) { return objects.get(key) ?? null; },
    async put(key, value) {
      if (fail(key)) throw new Error('injected storage failure');
      writes.push(key); objects.set(key, value);
    },
    async delete(key) { deletes.push(key); objects.delete(key); },
  };
  return { db: library(storage, join(dir, 'episodes.json')), objects, writes, deletes, failWith(fn) { fail = fn; } };
}

test('revisions preserve identity, upload fresh media before feed switch, and keep original objects', async (t) => {
  const { db, objects, writes, deletes } = await fixture(t);
  const original = await db.publish(config, prefix, makeEpisode('original'));
  const originalKeys = episodeKeys(slug);
  const feedBefore = objects.get('feed.xml');
  await assert.rejects(db.publish(config, prefix, makeEpisode('revision', 'Revised')), /already has different media/);
  assert.equal(objects.get('feed.xml'), feedBefore);
  writes.length = 0;
  const revised = await db.publish(config, prefix, makeEpisode('revision', 'Revised'), { replaceMedia: true });
  assert.equal(revised.slug, original.slug);
  assert.equal(revised.date, original.date);
  assert.notEqual(revised.mediaSlug, slug);
  assert.deepEqual(revised.retainedMediaSlugs, [slug]);
  const keys = episodeKeys(revised.mediaSlug);
  assert.deepEqual(writes, [keys.audio, keys.chapters, 'episodes.json', 'feed.xml']);
  assert.equal(objects.get(originalKeys.audio), 'audio-original');
  assert.ok(objects.has(originalKeys.chapters));
  assert.equal(objects.get(keys.audio), 'audio-revision');
  assert.deepEqual(deletes, []);
  const feed = objects.get('feed.xml');
  assert.equal((feed.match(/<item>/g) ?? []).length, 1);
  assert.ok(feed.includes('urn:infoxicator:private-pod:' + slug));
  assert.ok(feed.includes(prefix + '/' + keys.audio));
  assert.ok(feed.includes(prefix + '/' + keys.chapters));
  assert.ok(!feed.includes(prefix + '/' + originalKeys.audio));
  assert.equal((await db.load()).episodes[0].title, 'Revised');
  writes.length = 0;
  const unchanged = await db.publish(config, prefix, makeEpisode('revision', 'Updated title'));
  assert.equal(unchanged.mediaSlug, revised.mediaSlug);
  assert.deepEqual(unchanged.retainedMediaSlugs, [slug]);
  assert.deepEqual(writes, ['episodes.json', 'feed.xml']);
  const third = await db.publish(config, prefix, makeEpisode('third', 'Third', []), { replaceMedia: true });
  assert.deepEqual(third.retainedMediaSlugs, [slug, revised.mediaSlug]);
  assert.equal(objects.has(episodeKeys(third.mediaSlug).chapters), false);
  assert.ok(!objects.get('feed.xml').includes('<podcast:chapters'));
  // An intentional delete still cleans every revision, rather than leaving private media exposed.
  assert.equal(await db.delete(config, prefix, slug), true);
  for (const mediaSlug of [slug, revised.mediaSlug, third.mediaSlug]) {
    const k = episodeKeys(mediaSlug);
    assert.ok(!objects.has(k.audio)); assert.ok(!objects.has(k.chapters));
  }
  assert.equal((await db.load()).episodes.length, 0);
});

test('failed revision upload leaves original feed and index untouched; retry is safe', async (t) => {
  const { db, objects, failWith, deletes } = await fixture(t);
  await db.publish(config, prefix, makeEpisode('original'));
  const originalFeed = objects.get('feed.xml'), originalIndex = objects.get('episodes.json');
  failWith((key) => key.startsWith('episodes/rev-') && key.endsWith('.chapters.json'));
  await assert.rejects(db.publish(config, prefix, makeEpisode('revision'), { replaceMedia: true }), /injected/);
  assert.equal(objects.get('feed.xml'), originalFeed);
  assert.equal(objects.get('episodes.json'), originalIndex);
  assert.equal(objects.get(episodeKeys(slug).audio), 'audio-original');
  assert.deepEqual(deletes, []);
  failWith(() => false);
  const revised = await db.publish(config, prefix, makeEpisode('revision'), { replaceMedia: true });
  assert.ok(objects.get('feed.xml').includes(episodeKeys(revised.mediaSlug).audio));
});

test('failed feed refresh keeps prior enclosure valid and same-media retry finishes publication', async (t) => {
  const { db, objects, failWith } = await fixture(t);
  await db.publish(config, prefix, makeEpisode('original'));
  const originalFeed = objects.get('feed.xml');
  failWith((key) => key === 'feed.xml');
  await assert.rejects(db.publish(config, prefix, makeEpisode('revision'), { replaceMedia: true }), /injected/);
  assert.equal(objects.get('feed.xml'), originalFeed);
  assert.ok(objects.has(episodeKeys(slug).audio));
  const pending = (await db.load()).episodes[0];
  assert.ok(objects.has(episodeKeys(pending.mediaSlug).audio));
  failWith(() => false);
  const repaired = await db.publish(config, prefix, makeEpisode('revision'), { replaceMedia: true });
  assert.equal(repaired.mediaSlug, pending.mediaSlug);
  assert.ok(objects.get('feed.xml').includes(episodeKeys(repaired.mediaSlug).audio));
});
