import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readConfig } from '../cli/config.mjs';
import { library } from '../cli/episodes.mjs';

test('publishing and deleting recover when the feed upload is interrupted', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'infoxicator-library-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const config = await readConfig();
  const prefix = 'https://example.com/test';
  const objects = new Map();
  let failFeed = true;
  const storage = {
    async get(key) { return objects.get(key) ?? null; },
    async put(key, data) {
      if (key === 'feed.xml' && failFeed) throw new Error('Interrupted feed upload');
      objects.set(key, data);
    },
    async delete(key) { objects.delete(key); },
  };
  const pod = library(storage, join(directory, 'episodes.json'));
  const episode = {
    audio: 'fixture.mp3', chapterJson: '{"version":"1.2.0","chapters":[]}',
    entry: { slug: 'retry', title: 'Retry', duration: 10, size: 100, chapters: [], mediaHash: 'media1' },
  };
  await assert.rejects(pod.publish(config, prefix, episode), /Interrupted feed upload/);
  const staged = JSON.parse(objects.get('episodes.json'));
  assert.equal(staged.episodes.length, 1);
  assert.ok(objects.has('episodes/retry.mp3'));
  failFeed = false;
  assert.equal((await pod.publish(config, prefix, episode)).date, staged.episodes[0].date);
  await assert.rejects(pod.publish(config, prefix, {
    ...episode, entry: { ...episode.entry, mediaHash: 'media2' },
  }), /already has different media/);
  assert.match(objects.get('feed.xml'), /<item>/);

  failFeed = true;
  await assert.rejects(pod.delete(config, prefix, 'retry'), /Interrupted feed upload/);
  assert.ok(objects.has('episodes/retry.mp3'));
  assert.deepEqual(JSON.parse(objects.get('episodes.json')).pendingDeletes, ['retry']);
  failFeed = false;
  await pod.delete(config, prefix, 'retry');
  assert.ok(!objects.has('episodes/retry.mp3'));
  assert.deepEqual(JSON.parse(objects.get('episodes.json')), { episodes: [], pendingDeletes: [] });
  assert.doesNotMatch(objects.get('feed.xml'), /<item>/);
});
