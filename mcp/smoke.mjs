// Checks a running server end to end: MCP_ACCESS_KEY=... node mcp/smoke.mjs [origin] [--publish]
// Renders cost a few cents unless MOCK_TTS is on. --publish adds the test episode to that server's feed.
import assert from 'node:assert/strict';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';

const origin = process.argv[2]?.startsWith('http') ? process.argv[2] : 'http://localhost:8788';
const key = process.env.MCP_ACCESS_KEY;
if (!key) throw new Error('Set MCP_ACCESS_KEY.');

const anonymous = await fetch(`${origin}/mcp`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
assert.equal(anonymous.status, 401);
assert.match(anonymous.headers.get('www-authenticate') ?? '', /resource_metadata=/);
const wrong = await fetch(`${origin}/mcp`, { method: 'POST', headers: { Authorization: `Bearer ${'x'.repeat(43)}` }, body: '{}' });
assert.equal(wrong.status, 401);

const client = new Client({ name: 'pod-smoke', version: '1.0.0' });
await client.connect(new StreamableHTTPClientTransport(new URL(`${origin}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${key}` } } }));
const call = async (name, args = {}) => {
  const result = await client.callTool({ name, arguments: args });
  if (result.isError) throw new Error(`${name}: ${result.content[0].text}`);
  return JSON.parse(result.content[0].text);
};
const timed = async (label, action) => {
  const start = Date.now();
  const result = await action();
  console.log(`${label}: ${((Date.now() - start) / 1000).toFixed(1)}s`);
  return result;
};

const { tools } = await client.listTools();
assert.equal(tools.length, 7);
const guide = await call('get_format_guide', { format: 'custom' });
assert.ok(guide.hosts.Claire && guide.writing_style.includes('sentences'));

const saved = await call('save_script', {
  format: 'custom', title: 'Remote server check', summary: 'A short check of the remote podcast server.', notes: '- [MCP](https://modelcontextprotocol.io)',
  segments: [
    { title: 'Hello', dialogue: 'Sophie [warm]: Hello and welcome to a very quick check of your podcast server.' },
    { title: 'The idea', dialogue: 'Sophie: So where does this show get made now, Claire?\nClaire [upbeat]: Up in the cloud, Sophie, so any of your agents can make one.' },
    { title: 'Goodbye', dialogue: 'Sophie: That is the whole test. Thanks for listening, and see you soon.' },
  ],
});
console.log('script:', saved.script_id, 'estimate per variation: $' + saved.estimated_usd_per_variation);
const wanted = [{ name: 'original' }, { name: 'mark-dry', hosts: { Claire: { name: 'Mark' } }, music: false }];
await call('render_variations', { script_id: saved.script_id, variations: wanted });
const ready = await timed('two variations', async () => {
  for (const deadline = Date.now() + 240_000; Date.now() < deadline;) {
    const { variations } = await call('check_variations', { script_id: saved.script_id, wait_seconds: 20 });
    console.log(' ', variations.map(({ variation, state, voiced, total, error }) => `${variation} ${state}${total ? ` ${voiced}/${total}` : ''}${error ? `: ${error}` : ''}`).join(', '));
    if (variations.every(({ state }) => state === 'ready' || state === 'failed')) return variations;
  }
  throw new Error('Timed out.');
});
assert.deepEqual(ready.map(({ state }) => state), ['ready', 'ready']);
const [original] = ready.filter(({ variation }) => variation === 'original');
console.log('cost: $' + ready.reduce((sum, { usd }) => sum + usd, 0).toFixed(4), 'seconds:', ready.map(({ seconds }) => seconds).join(', '));

const audio = await fetch(original.audio_url);
const size = (await audio.arrayBuffer()).byteLength;
assert.ok(audio.ok && size > 10_000 && size === Number(audio.headers.get('content-length')));
const part = await fetch(original.audio_url, { headers: { Range: 'bytes=100-199' } });
assert.deepEqual([part.status, part.headers.get('content-range'), (await part.arrayBuffer()).byteLength], [206, `bytes 100-199/${size}`, 100]);
assert.equal((await fetch(original.audio_url.replace(/signature=./, 'signature=z'))).status, 404);

const again = await call('render_variations', { script_id: saved.script_id, variations: wanted });
assert.ok(again.variations.every(({ state }) => state === 'ready'), 'finished variations are not rendered again');
const library = await call('list_library');
assert.equal(library.scripts[0].script_id, saved.script_id);
console.log('published episodes on the feed:', library.published.length);
if (process.argv.includes('--publish')) console.log(await call('publish_episode', { script_id: saved.script_id, variation: 'original' }));
console.log(original.audio_url);
await client.close();
console.log('All checks passed.');
