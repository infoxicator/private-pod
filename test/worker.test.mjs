import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker, { parseRange, tokensMatch } from '../worker/src/index.ts';

const token = 'a'.repeat(64);
const origin = 'https://private.example';
const uploaded = new Date('2026-12-15T09:30:00Z');
const audio = Uint8Array.from({ length: 20 }, (_, index) => index);
const info = { size: audio.length, etag: 'version', httpEtag: '"version"', uploaded };
const key = 'episodes/test.mp3';

function setup() {
  const calls = [];
  const bucket = {
    async head(name) {
      calls.push(['head', name]);
      return name === key ? info : null;
    },
    async get(name, options) {
      calls.push(['get', name, options]);
      if (name !== key) return null;
      const { offset, length } = options?.range ?? { offset: 0, length: audio.length };
      return { ...info, body: audio.slice(offset, offset + length) };
    },
  };
  const request = async (path, options, env = {}) => {
    const response = await worker.fetch(new Request(origin + path, options), {
      PODCAST_TOKEN: token, POD_BUCKET: bucket, ...env,
    });
    assert.match(response.headers.get('cache-control'), /^private,/);
    assert.equal(response.headers.get('x-robots-tag'), 'noindex, nofollow, noarchive');
    return response;
  };
  return { request, calls };
}

test('token comparison uses both SHA-256 digests and rejects differences throughout the token', async () => {
  const calls = [];
  const original = crypto.subtle.digest;
  crypto.subtle.digest = function (algorithm, data) {
    calls.push(algorithm);
    return original.call(this, algorithm, data);
  };
  try {
    assert.equal(await tokensMatch(token, token), true);
    assert.equal(await tokensMatch('b' + token.slice(1), token), false);
    assert.equal(await tokensMatch(token.slice(0, -1) + 'b', token), false);
    assert.equal(await tokensMatch('', token), false);
    assert.deepEqual(calls, Array(8).fill('SHA-256'));
  } finally {
    crypto.subtle.digest = original;
  }
});

test('robots are blocked and auth failures and traversal never access the bucket', async () => {
  const { request, calls } = setup();
  const robots = await request('/robots.txt');
  assert.equal(robots.status, 200);
  assert.equal(await robots.text(), 'User-agent: *\nDisallow: /\n');
  for (const path of [
    '/', '/feed.xml', '/bad/feed.xml', `/${token}`, `/${token}/episodes/..`,
    `/${token}/episodes/..%2fcover.jpg`, `/${token}/episodes/a.b.mp3`,
    `/${token}/episodes/inner/test.mp3`, `/${token}/episodes/%252e%252e.mp3`,
    `/${token}/episodes.json`, `/${token}/episodes/test%2emp3`,
  ]) {
    const response = await request(path);
    assert.equal(response.status, 404);
    assert.equal(await response.text(), 'Not Found');
  }
  assert.equal((await request(`/${token}/feed.xml`, {}, { PODCAST_TOKEN: undefined })).status, 404);
  assert.equal((await request('/wrong/feed.xml', { method: 'POST' })).status, 404);
  assert.equal((await request(`/${token}/feed.xml`, { method: 'POST' })).status, 405);
  assert.deepEqual(calls, []);
});

test('GET and HEAD expose complete MP3 metadata, and HEAD ignores Range', async () => {
  const { request, calls } = setup();
  const path = `/${token}/${key}`;
  const head = await request(path, { method: 'HEAD', headers: { Range: 'bytes=1-2' } });
  assert.equal(head.status, 200);
  assert.equal(await head.text(), '');
  assert.equal(head.headers.get('accept-ranges'), 'bytes');
  assert.equal(head.headers.get('content-length'), String(audio.length));
  assert.equal(head.headers.get('content-type'), 'audio/mpeg');
  assert.equal(head.headers.get('etag'), info.httpEtag);
  assert.equal(head.headers.get('last-modified'), uploaded.toUTCString());
  assert.deepEqual(calls, [['head', key]]);
  const get = await request(path);
  assert.equal(get.status, 200);
  assert.deepEqual(new Uint8Array(await get.arrayBuffer()), audio);
});

test('closed, open and suffix byte ranges stream the exact requested bytes', async () => {
  const { request } = setup();
  const path = `/${token}/${key}`;
  for (const [range, start, end] of [
    ['bytes=0-3', 0, 3], ['bytes=14-', 14, 19], ['bytes=-5', 15, 19], ['bytes=-50', 0, 19],
    ['bytes=13-5000000000000000000000000', 13, 19],
  ]) {
    const response = await request(path, { headers: { Range: range } });
    assert.equal(response.status, 206);
    assert.equal(response.headers.get('content-range'), `bytes ${start}-${end}/20`);
    assert.equal(response.headers.get('content-length'), String(end - start + 1));
    assert.equal(response.headers.get('etag'), info.httpEtag);
    assert.deepEqual(new Uint8Array(await response.arrayBuffer()), audio.slice(start, end + 1));
  }
  const outdated = await request(path, { headers: { Range: 'bytes=0-2', 'If-Range': '"older"' } });
  assert.equal(outdated.status, 200);
  assert.deepEqual(new Uint8Array(await outdated.arrayBuffer()), audio);
});

test('invalid and unsatisfiable byte ranges return 416 with the object size', async () => {
  const { request, calls } = setup();
  for (const range of ['bytes=20-', 'bytes=6-2', 'bytes=-0', 'bytes=-', 'bytes=0-1,5-7', 'items=0-4', 'bytes=']) {
    const response = await request(`/${token}/${key}`, { headers: { Range: range } });
    assert.equal(response.status, 416);
    assert.equal(response.headers.get('content-range'), 'bytes */20');
    assert.equal(response.headers.get('content-length'), '0');
  }
  assert.ok(calls.every(([method]) => method === 'head'));
  assert.equal(parseRange('bytes=0-', 0), null);
});
