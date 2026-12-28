import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { makeStudio } from '../cli/studio/index.mjs';
import { listenStudio } from '../cli/studio/server.mjs';
import { scheduleFields, schedulePlist, scheduleWindow } from '../cli/studio/schedule.mjs';
import { openStore, withStudioLock } from '../cli/studio/store.mjs';
import { makeGemini, textPart, turn } from '../cli/studio/gemini.mjs';
import { publicAddress, readShow } from '../cli/studio/shows.mjs';
import { parseAttachments } from '../cli/studio/agent.mjs';
import { inspectMp3 } from '../cli/render.mjs';
import { run } from '../cli/system.mjs';

const config = {
  author: 'Taylor Example', ttsModel: 'gemini-3.8-flash-tts', studio: { model: 'gemini-3-test', listener: 'Robin Example' },
};
const empty = async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'studio-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
};
const attach = (name, text) => ({ name, data: Buffer.from(text).toString('base64') });

test('Studio resumes interrupted jobs and sanitises chat state at startup', async (t) => {
  const dir = await empty(t);
  const store = await openStore(dir);
  await store.change((s) => {
    s.jobs['studio-test'] = { status: 'running', stage: 'Mixing', voiced: 3 };
    s.jobs['studio-routine'] = { slug: 'studio-routine', status: 'running', stage: 'Voicing', context: { routineId: 'morning' } };
    s.routines.morning = { last: { slug: 'studio-routine', status: 'running' } };
    s.chats.main.pending = true;
  });
  const restarted = await openStore(dir);
  assert.equal(restarted.data.jobs['studio-test'].status, 'interrupted');
  assert.equal(restarted.data.jobs['studio-test'].stage, 'Mixing');
  assert.equal(restarted.data.jobs['studio-test'].voiced, 3);
  assert.equal(restarted.data.routines.morning.last.status, 'interrupted');
  assert.equal(restarted.data.chats.main.pending, false);
  assert.match(restarted.data.chats.main.error, /retry/i);
  await withStudioLock(dir, async () => {
    assert.equal(await withStudioLock(dir, () => assert.fail('busy Studio must skip due run'), { skip: true }), undefined);
  });
});

test('routines have one slot per local date including both British clock changes', () => {
  const routine = scheduleFields({ days: [0, 0], time: '01:30', zone: 'Europe/London' });
  assert.deepEqual(routine.days, [0]);
  const spring = scheduleWindow(routine, Date.parse('2026-03-29T02:00:00Z'));
  assert.equal(spring.previous.key, '2026-03-29');
  assert.equal(spring.previous.timestamp, Date.parse('2026-03-29T01:30:00Z'));
  const autumn = scheduleWindow(routine, Date.parse('2026-10-25T01:50:00Z'));
  assert.equal(autumn.previous.timestamp, Date.parse('2026-10-25T00:30:00Z'));
  assert.equal(autumn.next.key, '2026-11-01');
  assert.throws(() => scheduleFields({ days: [], time: '07:00' }), /at least one day/);
});

test('LaunchAgent plist contains explicit executable arguments and a private state path', async (t) => {
  const dir = await empty(t);
  const file = join(dir, 'studio.plist');
  const plist = schedulePlist({ node: '/path with space/node', cli: '/pod&co/bin/pod.mjs', directory: '/pod&lt' });
  assert.match(plist, /<string>--run-due<\/string>/);
  assert.match(plist, /<string>\/pod&amp;co\/bin\/pod.mjs<\/string>/);
  assert.match(plist, /<key>StartInterval<\/key><integer>60<\/integer>/);
  if (process.platform === 'darwin') {
    await writeFile(file, plist);
    await run('plutil', ['-lint', file]);
  }
});

test('Gemini SSE handles split UTF-8, hides thoughts and captures tool calls, sources and usage', async () => {
  const calls = [];
  const actual = [];
  const expected = [
    { candidates: [{ content: { parts: [{ thought: true, text: 'hidden' }, { text: 'Voilà' }] } }] },
    { candidates: [{ content: { parts: [{ functionCall: { name: 'propose_episode', args: { title: 'A title' } } }] },
      groundingMetadata: { groundingChunks: [{ web: { title: 'Source', uri: 'https://example.com/' } }], webSearchQueries: ['Studio'] },
      finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 7 } },
  ];
  const bytes = Buffer.from(expected.map((item) => 'data: ' + JSON.stringify(item) + '\r\n\r\n').join(''));
  const gemini = makeGemini({
    key: 'fixture', model: 'gemini-3-test', onUsage: (...args) => calls.push(args),
    fetcher: async (url, options) => {
      assert.match(url, /:streamGenerateContent\?alt=sse$/);
      assert.doesNotMatch(url, /fixture/);
      assert.equal(options.headers['x-goog-api-key'], 'fixture');
      return new Response(new ReadableStream({ start(controller) {
        for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
        controller.close();
      } }));
    },
  });
  const result = await gemini({ contents: [turn('user', textPart('Test'))], onText: (part) => actual.push(part) });
  assert.deepEqual(actual, ['Voilà']);
  assert.equal(result.parts.at(-1).functionCall.name, 'propose_episode');
  assert.deepEqual(result.sources, [{ title: 'Source', url: 'https://example.com/' }]);
  assert.deepEqual(calls, [['gemini-3-test', { promptTokenCount: 10, candidatesTokenCount: 7 }, 1]]);
});

test('public podcast metadata is plain text and private address ranges are excluded', () => {
  for (const address of ['127.0.0.1', '10.0.0.1', '169.254.169.254', '100.64.0.1', '192.168.1.1',
    '::1', '::ffff:127.0.0.1', 'fd12::1', 'fe80::1', '2002:7f00:1::']) assert.equal(publicAddress(address), false, address);
  for (const address of ['8.8.8.8', '2606:4700::1111']) assert.equal(publicAddress(address), true, address);
  const result = readShow('<rss><channel><title>A &amp; B</title><item><title>Episode</title>' +
    '<description><![CDATA[<p>Short &amp; sweet</p>]]></description></item></channel></rss>', 'https://example.com/');
  assert.equal(result.title, 'A & B');
  assert.equal(result.episodes[0].description, 'Short & sweet');
  assert.equal(parseAttachments([attach('booking.ics', 'BEGIN:VCALENDAR')])[0].mimeType, 'text/plain');
  assert.throws(() => parseAttachments([attach('attachment.exe', 'text')]), /choose/i);
  assert.throws(() => parseAttachments(Array(5).fill(attach('note.txt', 'test'))), /four/);
});

test('mock Studio voices and mixes an attached travel guide, plays ranges and keeps feed actions explicit', { timeout: 20_000 }, async (t) => {
  const dir = await empty(t);
  const studio = await makeStudio({ dir, config, mock: true });
  const { action, snapshot, episodes, store } = studio;
  assert.equal(snapshot().listener, 'Robin');
  const { id } = await action({ type: 'chat-new', flow: 'travel' });
  await action({ type: 'chat-send', chatId: id, text: '', files: [attach('booking.txt', 'Destination: York\nDates: 12–14 May')] });
  await action({ type: 'flow', chatId: id, flow: 'travel', minutes: 1 });
  const card = snapshot().chats[id].messages.find((item) => item.kind === 'plan');
  assert.match(card.plan.title, /York/);
  assert.equal('context' in card, false);
  const { slug } = await action({ type: 'create', chatId: id, id: card.id });
  await episodes.wait();
  const ep = snapshot().creations.find((item) => item.slug === slug);
  assert.equal(snapshot().jobs[slug].status, 'ready', snapshot().jobs[slug].error);
  assert.equal(ep.published, false);
  assert.match(ep.transcript, /12–14 May/);
  assert.match(ep.notes, /Mock research source/);
  assert.equal(snapshot().usage.length, 0);
  const media = await episodes.media(slug);
  const info = await inspectMp3(media.path);
  assert.ok(info.duration >= 48 && info.duration <= 72, `duration was ${info.duration}`);
  assert.equal(info.chapters.length, 3);

  const http = await listenStudio({ port: 0, events: store.events, snapshot, action, episodes });
  t.after(() => http.close());
  const evil = await fetch(http.origin + '/api/action', {
    method: 'POST', body: '{}', headers: { origin: 'https://example.com', 'content-type': 'application/json', 'x-pod-studio': '1' },
  });
  assert.equal(evil.status, 403);
  const range = await fetch(http.origin + '/media/' + slug + '.mp3', { headers: { range: 'bytes=0-15' } });
  assert.equal(range.status, 206);
  assert.equal((await range.arrayBuffer()).byteLength, 16);
  await action({ type: 'publish', id: slug });
  assert.equal(snapshot().creations.find((item) => item.slug === slug).published, true);
  await action({ type: 'unpublish', id: slug });
  assert.equal(snapshot().creations.find((item) => item.slug === slug).published, false);
  assert.ok((await readFile(join(dir, 'studio.json'), 'utf8')).includes(slug));
  await studio.agent.shutdown();
});

test('missing Gemini key reports setup without making a request', async (t) => {
  const dir = await empty(t);
  const studio = await makeStudio({ dir, config, mock: false });
  assert.equal(studio.snapshot().canGenerate, false);
  await assert.rejects(studio.action({ type: 'chat-send', text: 'Research an episode' }), /GEMINI_API_KEY/);
});

test('Studio has no default writing model and never calls Gemini without one', async (t) => {
  let calls = 0;
  const studio = await makeStudio({
    dir: await empty(t), config: { ...config, studio: {} }, mock: false, apiKey: 'fixture',
    geminiFetcher: async () => { calls++; throw new Error('Unexpected Gemini call'); },
  });
  assert.equal(studio.snapshot().canGenerate, false);
  assert.match(studio.snapshot().setupHelp, /studio\.model/);
  await assert.rejects(studio.action({ type: 'chat-send', text: 'Research an episode' }), /studio\.model/);
  await assert.rejects(makeGemini({ key: 'fixture', fetcher: async () => { calls++; } })({ contents: [] }), /studio\.model/);
  assert.equal(calls, 0);
});

test('a missed scheduled slot catches up once and can add the generated episode to the mock feed', { timeout: 12_000 }, async (t) => {
  const dir = await empty(t);
  const studio = await makeStudio({ dir, config, mock: true });
  const { id } = await studio.action({ type: 'routine-save', title: 'A morning briefing', topic: 'One local fact',
    minutes: 1, days: [0, 1, 2, 3, 4, 5, 6], time: '08:00', zone: 'Europe/London', autoPublish: true });
  await studio.store.change((state) => { state.routines[id].since = '2025-01-01T00:00:00.000Z'; });
  await Promise.all([studio.runDue(), studio.runDue()]);
  await studio.episodes.wait();
  const episode = studio.snapshot().creations.find((ep) => ep.routineId === id);
  assert.ok(episode?.published);
  await studio.runDue();
  assert.equal(studio.snapshot().creations.filter((ep) => ep.routineId === id).length, 1);
  assert.equal(studio.snapshot().routines[0].last.status, 'ready');
});
