import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { root } from '../cli/config.mjs';
import { durationLabel } from '../cli/feed.mjs';
import { run } from '../cli/system.mjs';

const cli = join(root, 'bin', 'pod.mjs');
const sample = join(root, 'examples', 'sample-episode');

async function getPort() {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  return port;
}

function id3Frames(buffer) {
  assert.equal(buffer.subarray(0, 3).toString(), 'ID3');
  assert.equal(buffer[3], 3);
  const size = [...buffer.subarray(6, 10)].reduce((value, byte) => (value << 7) | byte, 0);
  const frames = [];
  for (let offset = 10; offset + 10 <= size + 10;) {
    const name = buffer.subarray(offset, offset + 4).toString();
    if (name === '\0\0\0\0') break;
    frames.push(name);
    offset += 10 + buffer.readUInt32BE(offset + 4);
  }
  return frames;
}

test('CLI mock render, local publishing, and playback through Wrangler and R2', { timeout: 120_000 }, async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), 'infoxicator-integration-'));
  t.after(() => rm(scratch, { recursive: true, force: true }));
  const audioPath = join(scratch, 'episode.mp3');
  const chapterPath = join(scratch, 'chapter-markers.json');
  const token = randomBytes(32).toString('hex');
  const origin = `http://127.0.0.1:${await getPort()}`;
  const env = {
    ...process.env, PODCAST_TOKEN: token, POD_LOCAL_BASE_URL: origin,
    POD_STATE_DIR: join(scratch, 'state'), POD_R2_PERSIST: join(scratch, 'r2'),
  };
  const pod = async (...args) => (await run(process.execPath, [cli, ...args], { cwd: scratch, env })).stdout;
  const dryRun = JSON.parse(await pod('render', '--segments', join(sample, '02-architecture.txt'), join(sample, '01-intro.txt'),
    '--out', audioPath, '--model', 'offline-check', '--dry-run', '--json'));
  assert.equal(dryRun.model, 'offline-check');
  assert.deepEqual(dryRun.chapters.map(({ title }) => title), ['A podcast just for you', 'How the private feed works']);
  const render = JSON.parse(await pod('render', '--segments', sample, '--out', audioPath, '--chapters-out', chapterPath,
    '--title', 'Private by Design', '--mock-tts', '--json'));
  const audio = await readFile(audioPath);
  assert.equal(render.size, audio.length);
  const chapters = JSON.parse(await readFile(chapterPath, 'utf8'));
  assert.equal(chapters.version, '1.2.0');
  assert.equal(chapters.chapters.length, 2);
  const frames = id3Frames(audio);
  assert.equal(frames.filter((name) => name === 'CTOC').length, 1);
  assert.equal(frames.filter((name) => name === 'CHAP').length, 2);
  const probe = JSON.parse((await run('ffprobe', ['-v', 'error', '-show_chapters', '-show_streams',
    '-print_format', 'json', audioPath])).stdout);
  assert.equal(probe.streams[0].codec_name, 'mp3');
  assert.equal(probe.streams[0].channels, 1);
  assert.equal(probe.streams[0].bit_rate, '128000');
  assert.deepEqual(probe.chapters.map((item) => item.tags.title), chapters.chapters.map((item) => item.title));
  assert.deepEqual(probe.chapters.map((item) => Number(item.start_time)), chapters.chapters.map((item) => item.startTime));
  assert.ok(Math.abs(Number(probe.chapters[1].start_time) - Number(probe.chapters[0].end_time) - 0.8) < 0.001);
  const { stderr } = await run('ffmpeg', ['-hide_banner', '-nostats', '-i', audioPath,
    '-af', 'loudnorm=I=-16:TP=-1.5:LRA=11:print_format=json', '-f', 'null', '-']);
  const measured = JSON.parse(stderr.slice(stderr.lastIndexOf('{'), stderr.lastIndexOf('}') + 1));
  assert.ok(Math.abs(Number(measured.input_i) + 16) < 1);
  assert.ok(Number(measured.input_tp) <= -1.5);

  await pod('set-cover', join(root, 'assets', 'cover.jpg'), '--local');
  const publishArgs = ['publish', '--title', 'Private by Design', '--audio', audioPath, '--chapters', chapterPath,
    '--notes', join(sample, 'notes.md'), '--slug', 'private-by-design', '--local', '--json'];
  const episode = JSON.parse(await pod(...publishArgs));
  const retry = JSON.parse(await pod(...publishArgs));
  assert.equal(episode.date, retry.date);
  assert.equal(JSON.parse(await pod('list', '--local', '--json')).length, 1);
  assert.equal(JSON.parse(await pod('list', '--local', '--cached', '--json'))[0].slug, episode.slug);

  const server = spawn(process.execPath, [cli, 'dev'], { cwd: scratch, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  for (const pipe of [server.stdout, server.stderr]) pipe.on('data', (chunk) => { log += chunk; });
  const closed = once(server, 'close');
  try {
    let robots;
    for (let attempt = 0; attempt < 80 && !robots && server.exitCode === null; attempt++) {
      try {
        robots = await fetch(origin + '/robots.txt', { signal: AbortSignal.timeout(500) });
      } catch {
        await delay(200);
      }
    }
    assert.ok(robots, 'Local Wrangler did not start. ' + log.replaceAll(token, '[redacted]'));
    assert.equal(robots.status, 200);
    assert.ok(!log.includes(token), 'Wrangler output included the local token');
    const bad = await fetch(origin + '/' + 'z'.repeat(64) + '/feed.xml');
    assert.equal(bad.status, 404);
    assert.equal(bad.headers.get('x-robots-tag'), 'noindex, nofollow, noarchive');
    const prefix = origin + '/' + token;
    const feed = await fetch(prefix + '/feed.xml');
    assert.equal(feed.status, 200);
    assert.equal(feed.headers.get('content-type'), 'application/rss+xml; charset=utf-8');
    assert.equal(feed.headers.get('cache-control'), 'private, no-cache');
    assert.equal(feed.headers.get('x-robots-tag'), 'noindex, nofollow, noarchive');
    const rss = await feed.text();
    await run('xmllint', ['--noout', '-'], { input: rss });
    assert.match(rss, /<itunes:block>yes<\/itunes:block>/);
    assert.equal((rss.match(/<item>/g) ?? []).length, 1);
    const { startTime } = chapters.chapters[1];
    assert.ok(rss.includes(`episodes/private-by-design.mp3#t=${startTime}">${durationLabel(startTime)}`));
    const file = prefix + '/episodes/private-by-design.mp3';
    const head = await fetch(file, { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(Number(head.headers.get('content-length')), audio.length);
    assert.equal(head.headers.get('accept-ranges'), 'bytes');
    const range = await fetch(file, { headers: { Range: 'bytes=0-1023' } });
    assert.equal(range.status, 206);
    assert.equal(range.headers.get('content-range'), `bytes 0-1023/${audio.length}`);
    assert.equal(range.headers.get('content-length'), '1024');
    assert.equal(range.headers.get('x-robots-tag'), 'noindex, nofollow, noarchive');
    assert.deepEqual(Buffer.from(await range.arrayBuffer()), audio.subarray(0, 1024));
    const full = await fetch(file);
    assert.equal(full.status, 200);
    assert.deepEqual(Buffer.from(await full.arrayBuffer()), audio);
    assert.equal((await fetch(prefix + '/episodes/..%2Ffeed.xml')).status, 404);
    const invalid = await fetch(file, { headers: { Range: `bytes=${audio.length}-` } });
    assert.equal(invalid.status, 416);
    assert.equal(invalid.headers.get('content-range'), `bytes */${audio.length}`);
    const chapterResponse = await fetch(prefix + '/episodes/private-by-design.chapters.json');
    assert.equal(chapterResponse.headers.get('content-type'), 'application/json+chapters; charset=utf-8');
    assert.deepEqual(await chapterResponse.json(), chapters);
    const cover = await fetch(prefix + '/cover.jpg');
    assert.equal(cover.headers.get('content-type'), 'image/jpeg');
    assert.equal(cover.headers.get('cache-control'), 'private, max-age=3600');
    const jpeg = Buffer.from(await cover.arrayBuffer());
    assert.deepEqual([...jpeg.subarray(0, 2)], [0xff, 0xd8]);

    assert.ok(JSON.parse(await pod('delete', episode.slug, '--local', '--json')).deleted);
    assert.equal((await fetch(file)).status, 404);
    assert.equal((await fetch(prefix + '/episodes/private-by-design.chapters.json')).status, 404);
    assert.doesNotMatch(await (await fetch(prefix + '/feed.xml')).text(), /<item>/);
  } finally {
    if (server.pid && server.exitCode === null) {
      try { process.kill(-server.pid, 'SIGTERM'); } catch (error) {
        if (error.code !== 'ESRCH') throw error;
      }
    }
    await closed;
  }
});
