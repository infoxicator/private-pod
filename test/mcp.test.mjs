import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';

// The state folder is read once, on import.
const dir = await mkdtemp(join(tmpdir(), 'pod-mcp-'));
process.env.POD_STATE_DIR = dir;
const { readConfig, root } = await import('../cli/config.mjs');
const { inspectMp3 } = await import('../cli/render.mjs');
const { pcmToWav } = await import('../cli/tts.mjs');
const { makeScripts } = await import('../cli/mcp/scripts.mjs');
const config = await readConfig();

const token = 'ab'.repeat(32);
const script = {
  format: 'custom', title: 'Tiny agents', summary: 'Why small agents work.', notes: '- [Source](https://example.com)',
  segments: [
    { title: 'Intro', dialogue: 'Sophie [warm]: Hello and welcome. I am Sophie, and Claire is here too.' },
    { title: 'The idea', dialogue: 'Sophie: What makes a small agent work so well?\nClaire [upbeat]: It has one job, Sophie, and it does that job properly.' },
    { title: 'Goodbye', dialogue: 'Sophie: Thanks for listening today. See you on the next one.' },
  ],
};

after(() => rm(dir, { recursive: true, force: true }));

const finished = async (scripts, id) => {
  const all = await scripts.check(id, undefined, 40);
  assert.deepEqual(all.map(({ state, error }) => [state, error]), all.map(() => ['ready', undefined]));
  return all;
};

function voicedServer(name, options = {}) {
  const calls = [];
  const pcm = Buffer.alloc(24000 * 2);
  for (let index = 0; index < pcm.length / 2; index++) pcm.writeInt16LE(Math.round(9000 * Math.sin(index / 12)), index * 2);
  const scripts = makeScripts({ dir: join(dir, name), config, keyAccess: async () => 'test-key', fetcher: async (_, { body }) => {
    calls.push(JSON.parse(body));
    if (options.fail?.(calls.length)) return new Response('', { status: options.status ?? 500 });
    return Response.json({
      candidates: [{ content: { parts: [{ inlineData: { mimeType: 'audio/wav', data: pcmToWav(pcm).toString('base64') } }] } }],
      usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 1000 },
    });
  }, ...options });
  return { scripts, calls };
}

test('an MCP client can write a script, render variations and find them again', { timeout: 60_000 }, async () => {
  const client = new Client({ name: 'test', version: '1.0.0' });
  await client.connect(new StdioClientTransport({
    command: process.execPath, args: [join(root, 'bin', 'pod.mjs'), 'mcp', '--mock'],
    env: { ...process.env, POD_STATE_DIR: join(dir, 'stdio') },
  }));
  const call = async (name, args = {}) => {
    const result = await client.callTool({ name, arguments: args });
    const { text } = result.content[0];
    return result.isError ? { error: text } : JSON.parse(text);
  };
  try {
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map(({ name }) => name).sort(), ['check_variations', 'get_episode', 'get_format_guide', 'list_library', 'publish_episode', 'render_variations', 'save_script']);
    assert.equal(tools.find(({ name }) => name === 'publish_episode').annotations.destructiveHint, true);
    const guide = await call('get_format_guide');
    assert.ok(guide.formats['travel-guide'] && guide.hosts.Claire && guide.writing_style.includes('sentences'));

    const refused = await call('save_script', { ...script, segments: [{ title: 'Bad', dialogue: 'Sophie: Run npm install from https://example.com now.' }] });
    assert.match(refused.error, /not saved[\s\S]*links, code/);

    const saved = await call('save_script', script);
    assert.deepEqual(saved.hosts, ['Sophie', 'Claire']);
    await call('render_variations', { script_id: saved.script_id, variations: [{ name: 'original' }, { name: 'mark-dry', hosts: { Claire: { name: 'Mark' } }, music: false }] });
    const { variations } = await call('check_variations', { script_id: saved.script_id, wait_seconds: 40 });
    assert.deepEqual(variations.map(({ state }) => state), ['ready', 'ready']);
    for (const { audio } of variations) assert.ok((await inspectMp3(audio)).duration > 1);
    const { scripts } = await call('list_library');
    assert.equal(scripts[0].variations.length, 2);
    assert.equal((await call('get_episode', { id: saved.script_id })).segments.length, 3);
    assert.equal((await call('publish_episode', { script_id: saved.script_id, variation: 'original' })).published, false);
  } finally { await client.close(); }
});

test('variations recast hosts, reuse unchanged voices and do not charge twice', async () => {
  const { scripts, calls } = voicedServer('reuse');
  const { script_id: id, estimated_usd_per_variation: estimate } = await scripts.save(script);
  assert.ok(estimate > 0);
  await scripts.render(id, [{ name: 'original' }]);
  const [first] = await finished(scripts, id);
  assert.equal(calls.length, 3);
  assert.ok(first.usd > 0);

  await scripts.render(id, [{ name: 'original' }]);
  await scripts.render(id, [{ name: 'dry', music: false }]);
  await finished(scripts, id);
  assert.equal(calls.length, 3, 'the same voices serve a repeat and a new mix');

  await scripts.render(id, [{ name: 'swap', hosts: { Sophie: { name: 'Claire' }, Claire: { name: 'Sophie' } } }, { name: 'calm', style: 'Calm and slow.' }]);
  await finished(scripts, id);
  const swapped = calls.map((body) => body.contents[0].parts.map(({ text }) => text).join(' ')).find((text) => text.includes('I am Claire'));
  assert.match(swapped, /I am Claire, and Sophie is here too/);
  assert.ok(calls.some((body) => JSON.stringify(body).includes('Calm and slow.')));

  await assert.rejects(scripts.render(id, [{ name: 'x', hosts: { Bob: { name: 'Mark' } } }]), /does not speak/);
  await assert.rejects(scripts.render(id, [{ name: 'x', hosts: { Claire: { name: 'Zed' } } }]), /No voice is set for "Zed"/);
  await assert.rejects(scripts.render(id, [{ name: 'x', hosts: { Claire: { name: 'Sophie' } } }]), /both be called "Sophie"/);
  await scripts.close();
});

test('failed voices are retried, and a second render continues from what was saved', async () => {
  const flaky = voicedServer('flaky', { fail: (count) => count === 1 });
  const { script_id: id } = await flaky.scripts.save(script);
  await flaky.scripts.render(id, [{ name: 'original' }]);
  await finished(flaky.scripts, id);
  assert.equal(flaky.calls.length, 4);

  let broken = true;
  const denied = voicedServer('denied', { status: 403, fail: (count) => broken && count === 3 });
  const { script_id: other } = await denied.scripts.save(script);
  await denied.scripts.render(other, [{ name: 'original' }]);
  const [failed] = await denied.scripts.check(other, undefined, 20);
  assert.equal(failed.state, 'failed');
  assert.match(failed.error, /HTTP 403/);
  broken = false;
  await denied.scripts.render(other, [{ name: 'original' }]);
  const [resumed] = await finished(denied.scripts, other);
  assert.equal(resumed.reused_voices, 2);
  assert.equal(denied.calls.length, 4);
});

test('a render whose server has gone is reported as interrupted', async () => {
  const { scripts } = voicedServer('stale');
  const { script_id: id } = await scripts.save(script);
  await scripts.render(id, [{ name: 'original' }]);
  await finished(scripts, id);
  const path = join(dir, 'stale', id, 'variations', 'original', 'status.json');
  await writeFile(path, JSON.stringify({ ...JSON.parse(await readFile(path, 'utf8')), state: 'voicing', pid: 2 ** 30 }));
  assert.equal((await scripts.check(id))[0].state, 'interrupted');
});

test('publishing uses the rendered version, protects existing episodes and keeps the feed token private', async () => {
  const objects = new Map();
  const storage = {
    get: async (key) => objects.get(key) ?? null,
    put: async (key, data, _type, file) => { objects.set(key, file ? (await stat(data)).size : data); },
    delete: async (key) => { objects.delete(key); },
  };
  const { scripts } = voicedServer('publish', { storageFactory: () => storage, feedAccess: async () => token });
  const { script_id: id } = await scripts.save(script);
  await assert.rejects(scripts.publish({ script_id: id, variation: 'original' }), /No variation/);
  await scripts.render(id, [{ name: 'original' }, { name: 'calm', style: 'Calm.', music: false }]);
  await finished(scripts, id);
  await scripts.save({ ...script, script_id: id, title: 'Edited later' });
  const result = await scripts.publish({ script_id: id, variation: 'original' });
  assert.deepEqual([result.slug, result.title], ['tiny-agents', 'Tiny agents']);
  assert.ok(!JSON.stringify(result).includes(token));
  assert.match(objects.get('feed.xml'), /Tiny agents/);
  await assert.rejects(scripts.publish({ script_id: id, variation: 'calm' }), /already has different media/);
  await scripts.publish({ script_id: id, variation: 'calm', replace: true });
  const { published } = await scripts.list(5);
  assert.equal(published.length, 1);
  assert.match((await scripts.get('tiny-agents')).notes, /example\.com/);
});
