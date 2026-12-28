import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { run } from '../cli/system.mjs';

const pod = new URL('../bin/pod.mjs', import.meta.url).pathname;
const briefing = { bot: 'example-bot', status: 'ready', headlines: [{ title: 'One headline' }] };
const draft = {
  title: 'Drafted show', summary: 'Written by a bot.', notesMd: '',
  segments: [{ role: 'hook', chapter: 'none', script: 'Sophie: Hello there.' }],
};

// Answers Kody from fixtures and fails loudly if anything else, such as Gemini, is called.
async function daily(t, { withDraft }) {
  const dir = await mkdtemp(join(tmpdir(), 'daily-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const stub = join(dir, 'stub.mjs');
  const rows = {
    briefings: [{ payload_json: JSON.stringify(briefing), updated_at: '2026-12-29T06:00:00Z' }],
    drafts: withDraft ? [{ author_bot: 'example-bot', payload_json: JSON.stringify(draft), updated_at: '2026-12-29T06:00:00Z' }] : [],
    episodes: [],
  };
  await writeFile(stub, `const rows = ${JSON.stringify(rows)};
globalThis.fetch = async (url, options) => {
  if (!String(url).startsWith('https://api.kody.codes/')) throw new Error('Unexpected request to ' + new URL(url).host);
  return Response.json({ rows: rows[/FROM (\\w+)/.exec(JSON.parse(options.body).query)[1]] });
};`);
  const env = { ...process.env, KODY_API_TOKEN: 'fixture', GEMINI_API_KEY: 'fixture', POD_STATE_DIR: dir };
  delete env.POD_EDITOR_MODEL;
  const result = await run(process.execPath,
    ['--import', pathToFileURL(stub).href, pod, 'daily', '--date', '2026-12-29', '--dry-run', '--json'], { env });
  return JSON.parse(result.stdout ?? result);
}

test('a day with briefings but no draft is skipped without calling a model', async (t) => {
  assert.deepEqual(await daily(t, { withDraft: false }), { skipped: true, reason: 'no_draft', date: '2026-12-29' });
});

test('a bot draft is used as written without calling a model', async (t) => {
  const result = await daily(t, { withDraft: true });
  assert.equal(result.title, 'Drafted show');
  assert.equal(result.source, 'draft:example-bot');
});
