import { fakeGemini } from '../test-support/gemini.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeGemini, runToolTurn, turn, textPart } from '../cli/studio/gemini.mjs';
import { chapterTitle, showVoice, validateDialogue } from '../cli/studio/editorial.mjs';
import { makeStudio } from '../cli/studio/index.mjs';
import { listenStudio } from '../cli/studio/server.mjs';
import { searchLimit, usageCost } from '../cli/studio/costs.mjs';
import { resolveSources } from '../cli/studio/research.mjs';
import { planOf } from '../cli/studio/episodes.mjs';

const config = { author: 'Sam Example', ttsModel: 'gemini-3.8-flash-tts', studio: { model: 'gemini-3-test', timeZone: 'Europe/London', prices: { 'gemini-3-test': [3, 15, 0.15] } } };
async function directory(t) {
  const dir = await mkdtemp(join(tmpdir(), 'studio-review-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function resultOf(studio, id = 'main') {
  for (let attempt = 0; attempt < 80; attempt++) {
    const chat = studio.snapshot().chats[id];
    if (!chat.pending) {
      assert.equal(chat.error, undefined);
      return chat.messages;
    }
    await pause(25);
  }
  assert.fail('Studio reply did not finish.');
}

test('round-one script structure fails the editorial pass and clean dialogue passes', async () => {
  const fixture = JSON.parse(await readFile(new URL('./fixtures/studio-first-draft.json', import.meta.url), 'utf8'));
  const report = validateDialogue(fixture, ['Sophie', 'Mark']);
  assert.match(report.issues.join(' '), /speaker on their own line/);
  assert.match(report.issues.join(' '), /both hosts/);
  assert.match(report.issues.join(' '), /ISO dates/);
  assert.equal(chapterTitle(fixture.segments[1].title), 'Headline Updates This Month');
  assert.equal(chapterTitle('[01:20] Tools we chose — Claire'), 'Tools we chose');
  assert.equal(planOf({ segments: ['00:00–01:00: Opening (Sophie)'] }).segments[0].title, 'Opening');
  assert.equal(planOf({ segments: [{ title: 'Talk', summary: 'Context', hosts: ['Claire'], targetSeconds: 35 }] }).segments[0].targetSeconds, 35);
  const passing = { segments: [
    { title: 'Opening', dialogue: 'Sophie [warm]: Sam, a small decision today could save a surprising amount of time.' },
    { title: 'A better approach', dialogue: [
      'Sophie: What goes wrong when the whole team uses different notes?',
      'Mark: People spend time looking for facts instead of using them.',
      'Sophie: That sounds familiar. Would a shared page help people get moving sooner?',
      'Mark: It helps if everyone knows where to look for the page.',
    ].join('\n') },
    { title: 'Until next time', dialogue: 'Mark: Try that with your next project. Sophie, thanks for a good chat today.' },
  ] };
  assert.deepEqual(validateDialogue(passing, ['Sophie', 'Mark']).issues, []);
  const guidance = await showVoice('Sam');
  assert.match(guidance, /Sam usually listens/);
  assert.match(guidance, /Banned AI clichés/);
});

test('tool continuation supports Gemini function-only, grounding-only and combined response shapes', async () => {
  const functionModel = (name, id, sig) => ({ functionCall: { name, id, args: { query: name } }, thoughtSignature: sig });
  const nativeGround = {
    groundingChunks: [{ web: { title: 'Field notes', uri: 'https://example.com/field' } }], webSearchQueries: ['field notes'],
  };
  const fixtures = [
    { label: 'function-only', parts: [functionModel('web_search', '1', 'signature-one')] },
    { label: 'grounding-only', parts: [{ text: 'The facts.' }], groundingMetadata: nativeGround },
    { label: 'combined', parts: [{ text: 'I found a source. ' }, functionModel('web_search', '1', 'signature-one'),
      functionModel('propose_routine', '2', 'signature-two')], groundingMetadata: nativeGround },
  ];
  for (const fixture of fixtures) {
    let rounds = 0;
    const called = [], sources = [], pieces = [];
    const gemini = makeGemini({ key: 'fixture', model: 'gemini-3-test', fetcher: async (_, options) => {
      const request = JSON.parse(options.body);
      const first = rounds++ === 0;
      if (!first) {
        assert.deepEqual(request.contents.at(-2).parts, fixture.parts);
        assert.deepEqual(request.contents.at(-1).parts.map(({ functionResponse }) => functionResponse.id), called.map((_, index) => String(index + 1)));
      }
      const candidate = first ? { content: { parts: fixture.parts }, groundingMetadata: fixture.groundingMetadata }
        : { content: { parts: [{ text: 'The cards are ready.' }] } };
      return new Response('data: ' + JSON.stringify({ candidates: [{ ...candidate, finishReason: 'STOP' }] }) + '\n\n');
    } });
    const results = await runToolTurn({ model: gemini, contents: [turn('user', textPart('Test'))],
      dispatch: async (name) => { called.push(name); return { ok: true }; },
      onText: (part) => pieces.push(part), onSources: (items) => sources.push(...items) });
    assert.equal(results.usedTools, fixture.label !== 'grounding-only');
    assert.equal(rounds, fixture.label === 'grounding-only' ? 1 : 2);
    assert.equal(sources.length, fixture.groundingMetadata ? 1 : 0);
    if (fixture.label === 'combined') assert.deepEqual(called, ['web_search', 'propose_routine']);
    assert.ok(pieces.length);
  }
});

test('grounding sources resolve concurrently, deduplicate canonical URLs and discard blocked destinations', async () => {
  const input = [
    { title: 'Domain', url: 'https://vertexaisearch.cloud.google.com/grounding-api-redirect/one' },
    { title: 'Same domain', url: 'https://vertexaisearch.cloud.google.com/grounding-api-redirect/two' },
    { title: 'Blocked', url: 'https://vertexaisearch.cloud.google.com/grounding-api-redirect/three' },
    { title: 'Blog', url: 'https://blog.example.com/article' },
  ];
  const resolved = await resolveSources(input, { fetchPage: async (url, signal) => {
    assert.ok(signal instanceof AbortSignal);
    if (/three/.test(url)) throw new Error('Blocked private destination');
    if (/blog/.test(url)) return { url, text: '<title>A field note</title>' };
    return { url: 'https://docs.example.com/reference?utm_campaign=test#notes', text: '<title>Project documentation</title>' };
  } });
  assert.deepEqual(resolved, [
    { title: 'Project documentation', url: 'https://docs.example.com/reference' },
    { title: 'A field note', url: 'https://blog.example.com/article' },
  ]);
  assert.equal(searchLimit(config), 6);
  assert.equal(searchLimit({ studio: { maxSearchQueries: 0 } }), 0);
  assert.equal(usageCost(config, [{ model: 'gemini-3-test', input: 0, output: 0, cached: 0, searches: 15 }]).searchUsd, 0.21);
});

test('chat can combine current research with a weekday routine proposal, and only a click changes state', async (t) => {
  const studio = await makeStudio({ dir: await directory(t), config, mock: true });
  const { action, snapshot } = studio;
  const a = await action({ type: 'chat-new', title: 'Travel', flow: 'travel' });
  assert.deepEqual(await action({ type: 'chat-new', title: 'Travel again', flow: 'travel' }), a);
  await action({ type: 'chat-send', text: 'Every weekday at 7am make me a 4 minute podcast about AI agent news and add it to my feed automatically. Who won the last Formula 1 race?' });
  const messages = await resultOf(studio);
  const preview = messages.find((item) => item.kind === 'confirmation');
  assert.match(messages.at(-1).text, /Harbour Grand Prix/);
  assert.equal(snapshot().routines.length, 0);
  assert.match(JSON.stringify(preview), /Monday, Tuesday, Wednesday, Thursday, Friday.*07:00.*Europe\/London.*AI agent news.*4 minutes.*On/);
  assert.equal('payload' in preview.preview, false);
  await action({ type: 'tool-confirm', id: preview.id });
  await assert.rejects(action({ type: 'tool-confirm', id: preview.id }), /no longer available/);
  assert.deepEqual(snapshot().routines[0].days, [1, 2, 3, 4, 5]);
  assert.equal(snapshot().routines[0].autoPublish, true);
  await action({ type: 'chat-send', text: 'Pause routine AI agent news' });
  const pauseCard = (await resultOf(studio)).filter((item) => item.kind === 'confirmation').at(-1);
  assert.equal(snapshot().routines[0].paused, false);
  await action({ type: 'tool-confirm', id: pauseCard.id });
  assert.equal(snapshot().routines[0].paused, true);
  await action({ type: 'chat-send', text: 'Every weekday at 6pm make me a 2 minute podcast about architecture and add it to my feed automatically.' });
  const newCard = (await resultOf(studio)).filter((item) => item.kind === 'confirmation').at(-1);
  assert.equal(newCard.preview.autoPublish, true);
  await action({ type: 'tool-confirm', id: newCard.id, autoPublish: false });
  assert.equal(snapshot().routines.find((item) => item.topic === 'architecture').autoPublish, false);
});

test('tokenless published audio reads from bounded R2 download and localhost redirects only page GET', async (t) => {
  let downloads = 0;
  const dir = await directory(t);
  const bytes = Buffer.from('fake-audio-byte-range');
  const studio = await makeStudio({
    dir, config: { ...config, baseUrl: 'https://example.com' }, mock: false,
    feedAccess: async () => { throw new Error('no feed token'); },
    storageFactory: async () => ({ download: async (key, path) => {
      assert.equal(key, 'episodes/episode-one.mp3');
      downloads++;
      await writeFile(path, bytes);
      return true;
    } }),
  });
  await studio.store.change((state) => state.published.push({
    slug: 'episode-one', title: 'One episode', date: new Date().toISOString(), chapters: [], duration: 3, size: bytes.length, published: true,
  }));
  const http = await listenStudio({ port: 0, events: studio.store.events, snapshot: studio.snapshot, action: studio.action, episodes: studio.episodes });
  t.after(() => http.close());
  const publicUrl = http.origin.replace('127.0.0.1', 'localhost');
  const redirect = await fetch(publicUrl, { redirect: 'manual' });
  assert.equal(redirect.status, 302);
  assert.equal(redirect.headers.get('location'), http.origin + '/');
  assert.equal((await fetch(publicUrl + '/api/state')).status, 403);
  const path = http.origin + '/media/episode-one.mp3';
  const chunks = await Promise.all([fetch(path, { headers: { range: 'bytes=0-3' } }), fetch(path, { headers: { range: 'bytes=4-7' } })]);
  assert.deepEqual(await Promise.all(chunks.map((response) => response.text())), ['fake', '-aud']);
  assert.equal(downloads, 1);
  assert.equal((await fetch(path, { method: 'HEAD' })).headers.get('content-length'), String(bytes.length));
  assert.equal(downloads, 1);
});

test('live-shaped episode makes a single grounded request, rewrites before voicing, and measures reported cost', { timeout: 12_000 }, async (t) => {
  const dir = await directory(t);
  const attempts = [];
  const voiceCalls = [];
  const invalid = JSON.parse(await readFile(new URL('./fixtures/studio-first-draft.json', import.meta.url), 'utf8'));
  const draft = { summary: 'Shared notes are easier to find and maintain.', takeaways: ['Give the notes one home.', 'Keep them short and up to date.'], segments: [
    { title: '00:00–00:12: Opening (Sophie)', dialogue: [
      'Sophie [warm]: Sam, a small decision today could save a surprising amount of time.',
      'Mark: A shared place for your notes is easier to remember.',
    ].join('\n') },
    { title: 'The useful change', dialogue: [
      'Sophie: What goes wrong when the whole team uses different notes?',
      'Mark: People spend time looking for facts instead of using them.',
      'Sophie: That sounds familiar. Would a shared page help people get moving sooner?',
      'Mark: It helps if everyone knows where to look for the page.',
    ].join('\n') },
    { title: 'Until next time', dialogue: [
      'Sophie: Give your next project a small page that everyone can find.',
      'Mark: Keep it current, and you will spend less time searching.',
      'Sophie: Thanks for listening, Sam. We will see you next time.',
    ].join('\n') },
  ] };
  const pcm = Buffer.alloc(24_000 * 2 * 17);
  for (let index = 0; index < pcm.length / 2; index++) pcm.writeInt16LE(Math.round(4000 * Math.sin(index / 19)), index * 2);
  const studio = await makeStudio({
    dir, config, mock: false, apiKey: 'fixture-only',
    sourceFetcher: async (url) => ({ url, text: '<title>Team records and ownership</title>' }),
    geminiFetcher: async (_url, request) => {
      const body = JSON.parse(request.body);
      const isSearch = Boolean(body.tools?.some((entry) => entry.googleSearch));
      attempts.push({ body, isSearch });
      const output = isSearch ? 'Focus on common notes, shared ownership and upkeep.'
        : JSON.stringify(attempts.length === 2 ? {
          ...invalid, takeaways: draft.takeaways, segments: invalid.segments.slice(0, 3).map((segment, index) =>
            index === 1 ? { ...segment, dialogue: 'Jordan: This line has an unapproved speaker and requires a repair.' } : segment),
        } : { segments: draft.segments.map((segment, index) => ({ ...segment, index })) });
      return fakeGemini(body, { text: output, thinking: 956, answer: 1083,
        grounding: isSearch ? { webSearchQueries: ['shared notes', 'shared ownership'],
          groundingChunks: [{ web: { title: 'Records', uri: 'https://example.com/team-records' } }] } : undefined });

    },
    ttsFetcher: async (_url, request) => {
      voiceCalls.push(JSON.parse(request.body));
      return Response.json({ candidates: [{ content: { parts: [
        { inlineData: { mimeType: 'audio/L16;rate=24000', data: pcm.toString('base64') } },
      ] } }], usageMetadata: { promptTokenCount: 35, candidatesTokenCount: 425 } });
    },
  });
  await studio.agent.propose('main', { title: 'Better team notes', summary: 'Help a team share useful information.', hosts: ['Sophie', 'Mark'], minutes: 1 });
  const id = studio.snapshot().chats.main.messages.find((item) => item.kind === 'plan').id;
  const { slug } = await studio.action({ type: 'create', id });
  await studio.episodes.wait();
  const view = studio.snapshot();
  assert.equal(view.jobs[slug].status, 'ready', view.jobs[slug].error);
  assert.equal(attempts.filter(({ isSearch }) => isSearch).length, 1);
  assert.equal(attempts.length, 3);
  assert.match(JSON.stringify(attempts.at(-1).body.contents), /targets/);
  assert.equal(attempts.at(-1).body.generationConfig.thinkingConfig.thinkingLevel, 'LOW');
  assert.equal(voiceCalls.length, 3);
  const ep = view.creations.find((entry) => entry.slug === slug);
  assert.equal(ep.chapters[0].title, 'Opening');
  assert.match(ep.notes, /## Takeaways/);
  assert.equal(ep.cost.searches, 2);
  assert.ok(ep.cost.usd > ep.cost.searchUsd);
});
