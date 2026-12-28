import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { isOwner, signAudio, verifyAudio } from '../src/access.ts';
import { makeScripts } from '../src/scripts.ts';
import { podServer } from '../src/server.ts';
import { keys } from '../src/storage.ts';

const read = (path) => readFile(new URL(`../../${path}`, import.meta.url), 'utf8');
const config = JSON.parse(await read('pod.config.json'));
const showBible = await read('shows/daily/format.md');
const token = 'ab'.repeat(32);
const script = {
  format: 'custom', title: 'Tiny agents', summary: 'Why small agents work.', notes: '- [Source](https://example.com)',
  segments: [
    { title: 'Intro', dialogue: 'Sophie [warm]: Hello and welcome. I am Sophie, and Claire is here too.' },
    { title: 'The idea', dialogue: 'Sophie: What makes a small agent work so well?\nClaire [upbeat]: It has one job, Sophie, and it does that job properly.' },
    { title: 'Goodbye', dialogue: 'Sophie: Thanks for listening today. See you on the next one.' },
  ],
};

/** The parts of R2 the server uses, including conditional writes. */
function fakeBucket() {
  const objects = new Map();
  let version = 0;
  const view = ({ data, etag }, key) => ({ key, etag, size: data.length, uploaded: new Date(), body: data, text: async () => data, json: async () => JSON.parse(data) });
  return {
    objects,
    head: async (key) => objects.has(key) ? view(objects.get(key), key) : null,
    get: async (key) => objects.has(key) ? view(objects.get(key), key) : null,
    async put(key, data, { onlyIf } = {}) {
      const existing = objects.get(key);
      if (onlyIf?.etagMatches && existing?.etag !== onlyIf.etagMatches) return null;
      if (onlyIf?.etagDoesNotMatch === '*' && existing) return null;
      objects.set(key, { data, etag: `v${++version}` });
      return view(objects.get(key), key);
    },
    delete: async (key) => { objects.delete(key); },
    async list({ prefix, delimiter }) {
      const found = [...objects.keys()].filter((key) => key.startsWith(prefix));
      return {
        truncated: false, objects: found.map((key) => view(objects.get(key), key)),
        delimitedPrefixes: delimiter ? [...new Set(found.map((key) => prefix + key.slice(prefix.length).split('/')[0] + '/'))] : [],
      };
    },
  };
}

function setup() {
  const bucket = fakeBucket();
  const created = [];
  const state = { status: 'running' };
  const renders = {
    create: async (options) => { created.push(options); },
    get: async () => ({ status: async () => { if (state.error) throw state.error; return { status: state.status }; } }),
  };
  const scripts = makeScripts({ bucket, renders, config, audioUrl: async (id, name) => `https://pod.test/${id}/${name}.mp3` });
  const stored = async (key) => (await bucket.get(key))?.json();
  const finish = async (id, name) => {
    const chapters = [{ title: 'Intro', startTime: 0 }, { title: 'The idea', startTime: 20 }];
    const plan = await stored(keys.plan(id, name));
    await bucket.put(keys.audio(id, name), `audio of ${name}`);
    await bucket.put(keys.status(id, name), JSON.stringify({
      ...await stored(keys.status(id, name)), state: 'ready', usd: 0.01, reused_voices: 0,
      episode: { chapterJson: JSON.stringify({ version: '1.2.0', chapters }), entry: {
        slug: 'draft', title: plan.title, summary: plan.summary, notes: plan.notes, duration: 60, size: 1000, chapters,
        mediaHash: createHash('sha256').update(name).digest('hex'),
      } },
    }));
  };
  return { bucket, created, state, renders, scripts, stored, finish };
}

test('an MCP client sees the tools and gets useful errors', async () => {
  const { scripts, created } = setup();
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await podServer({ config, showBible, scripts, mock: false }).connect(serverSide);
  const client = new Client({ name: 'test', version: '1.0.0' });
  await client.connect(clientSide);
  const call = async (name, args = {}) => {
    const { isError, content: [{ text }] } = await client.callTool({ name, arguments: args });
    return isError ? { error: text } : JSON.parse(text);
  };
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map(({ name }) => name).sort(), ['check_variations', 'get_episode', 'get_format_guide', 'list_library', 'publish_episode', 'render_variations', 'save_script']);
  assert.equal(tools.find(({ name }) => name === 'publish_episode').annotations.destructiveHint, true);
  const guide = await call('get_format_guide');
  assert.ok(guide.formats['travel-guide'] && guide.hosts.Claire && guide.writing_style.includes('sentences'));

  const refused = await call('save_script', { ...script, segments: [{ title: 'Bad', dialogue: 'Sophie: Run npm install from https://example.com now.' }] });
  assert.match(refused.error, /not saved[\s\S]*links, code/);
  const saved = await call('save_script', script);
  assert.deepEqual(saved.hosts, ['Sophie', 'Claire']);
  assert.ok(saved.estimated_usd_per_variation > 0);
  await call('render_variations', { script_id: saved.script_id });
  assert.deepEqual(created[0].params, { script: saved.script_id, variations: ['original'] });
  assert.equal((await call('list_library')).scripts[0].variations[0], 'original');
  await client.close();
});

test('variations recast hosts, share unchanged voices and are not rendered twice', async () => {
  const { scripts, created, stored, finish } = setup();
  const { script_id: id } = await scripts.save(script);
  const both = [{ name: 'original' }, { name: 'dry', music: false }];
  await Promise.all([scripts.render(id, both), scripts.render(id, both)]);
  assert.equal(created.flatMap(({ params }) => params.variations).length, 2, 'simultaneous calls start each variation once');
  const [original, dry] = await Promise.all(both.map(({ name }) => stored(keys.plan(id, name))));
  assert.deepEqual(original.voices, dry.voices);
  await assert.rejects(scripts.render(id, [{ name: 'original', style: 'Calm.' }]), /still rendering/);
  await finish(id, 'original');
  const before = created.length;
  assert.equal((await scripts.render(id, [{ name: 'original' }]))[0].state, 'ready');
  assert.equal(created.length, before);

  await scripts.render(id, [{ name: 'swap', hosts: { Sophie: { name: 'Claire' }, Claire: { name: 'Sophie' } } }]);
  const swapped = await stored(keys.plan(id, 'swap'));
  assert.match(swapped.chapters[0].script, /I am Claire, and Sophie is here too/);
  assert.notEqual(swapped.voices[0], original.voices[0]);
  await assert.rejects(scripts.render(id, [{ name: 'x', hosts: { Bob: { name: 'Mark' } } }]), /does not speak/);
  await assert.rejects(scripts.render(id, [{ name: 'x', hosts: { Claire: { name: 'Zed' } } }]), /No voice is set for "Zed"/);
  await assert.rejects(scripts.render(id, [{ name: 'x', hosts: { Claire: { name: 'Sophie' } } }]), /both be called "Sophie"/);
});

test('a stopped render is reported and can be restarted, but an unclear one is left running', async () => {
  const { scripts, created, state } = setup();
  const { script_id: id } = await scripts.save(script);
  assert.equal((await scripts.render(id, [{ name: 'original' }]))[0].state, 'voicing');
  state.error = new Error('network');
  assert.equal((await scripts.check(id))[0].state, 'voicing');
  state.error = undefined;
  state.status = 'errored';
  const [stopped] = await scripts.check(id);
  assert.deepEqual([stopped.state, /Render it again/.test(stopped.error)], ['failed', true]);
  await scripts.render(id, [{ name: 'original' }]);
  assert.equal(created.length, 2);
});

test('publishing uses the rendered version, protects the feed and keeps its token private', async () => {
  const { scripts, bucket, finish, stored } = setup();
  const { script_id: id } = await scripts.save(script);
  await scripts.render(id, [{ name: 'original' }, { name: 'calm', style: 'Calm.' }]);
  await assert.rejects(scripts.publish({ script_id: id, variation: 'original' }), /not ready/);
  await finish(id, 'original');
  await finish(id, 'calm');
  await assert.rejects(scripts.publish({ script_id: id, variation: 'original' }), /feed does not exist/);
  await bucket.put('feed.xml', `<atom:link href="https://feed.test/${token}/feed.xml" rel="self" type="application/rss+xml" />`);

  await scripts.save({ ...script, script_id: id, title: 'Edited later' });
  const result = await scripts.publish({ script_id: id, variation: 'original' });
  assert.deepEqual([result.slug, result.title], ['tiny-agents', 'Tiny agents']);
  assert.ok(!JSON.stringify(result).includes(token));
  assert.equal(await (await bucket.get('episodes/tiny-agents.mp3')).text(), 'audio of original');
  assert.match(await (await bucket.get('feed.xml')).text(), new RegExp(`https://feed.test/${token}/episodes/tiny-agents.mp3`));
  await assert.rejects(scripts.publish({ script_id: id, variation: 'calm' }), /already has different media/);
  await scripts.publish({ script_id: id, variation: 'calm', replace: true });
  assert.equal((await scripts.list(5)).published.length, 1);
  assert.match((await scripts.get('tiny-agents')).notes, /example\.com/);

  // The daily show can publish between this server reading the library and saving it.
  const put = bucket.put;
  bucket.put = async (key, ...rest) => {
    if (key === 'episodes/second.mp3') await put('episodes.json', JSON.stringify({ ...await stored('episodes.json'), marker: 'daily' }));
    return put(key, ...rest);
  };
  await assert.rejects(scripts.publish({ script_id: id, variation: 'original', slug: 'second' }), /changed while publishing/);
  assert.equal((await stored('episodes.json')).marker, 'daily');
});

test('only the owner key opens the server, and audio links cannot be changed or outlive a week', async () => {
  const key = 'k'.repeat(43);
  assert.equal(await isOwner(key, key), true);
  assert.equal(await isOwner('k', key), false);
  assert.equal(await isOwner('', undefined), false);
  assert.equal(await isOwner('short', 'short'), false);

  const now = Date.now();
  const link = await signAudio('https://pod.test', key, 'tiny-agents', 'calm', now);
  assert.ok(!link.includes(key));
  assert.deepEqual(await verifyAudio(new URL(link), key, now), { id: 'tiny-agents', name: 'calm' });
  assert.equal(await verifyAudio(new URL(link.replace('calm', 'other')), key, now), null);
  assert.equal(await verifyAudio(new URL(link.replace(/expires=\d/, 'expires=9')), key, now), null);
  assert.equal(await verifyAudio(new URL(link), undefined, now), null);
  assert.equal(await verifyAudio(new URL(link), 'j'.repeat(43), now), null);
  assert.equal(await verifyAudio(new URL(link), key, now + 8 * 24 * 3600 * 1000), null);
});
