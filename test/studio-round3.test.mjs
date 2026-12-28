import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Lexer } from 'marked';
import { childNodes, renderMarkdown } from '../studio/markdown.mjs';
import { makeStudio } from '../cli/studio/index.mjs';
import { attachmentStore } from '../cli/studio/agent.mjs';
import { betterDialogue, repairDialogue, shortTakeaways, validateDialogue } from '../cli/studio/editorial.mjs';
import { planCost, scriptBudget } from '../cli/studio/costs.mjs';
import { resolveSources } from '../cli/studio/research.mjs';

const config = { author: 'Sam Example', ttsModel: 'gemini-3.8-flash-tts', studio: { timeZone: 'Europe/London' } };
async function directory(t) {
  const dir = await mkdtemp(join(tmpdir(), 'pod-review-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function send(studio, text, options = {}) {
  await studio.action({ type: 'chat-send', text, ...options });
  for (let attempt = 0; attempt < 100; attempt++) {
    const chat = studio.snapshot().chats[options.chatId ?? 'main'];
    if (!chat.pending) {
      assert.equal(chat.error, undefined);
      return chat.messages;
    }
    await sleep(20);
  }
  assert.fail('Reply did not complete.');
}

const turns = [
  'Sophie [warm]: Sam, what would happen if one small habit changed your mornings?',
  'Mark [curious]: A single shared page might spare us ten minutes today.',
  'Sophie [upbeat]: That sounds good until someone forgets to update the notes.',
  'Mark [warm]: Choose one owner and give them five minutes after lunch.',
  'Sophie [curious]: The rest of us can tell them what is missing.',
  'Mark [warm]: Thanks for listening, Sam. We will see you next time.',
];
const recordedDraft = {
  summary: 'A guide to using a shared page for team decisions.',
  takeaways: ['Start with one page for the next decision and agree who will keep it current.'],
  segments: [
    { title: 'Opening', dialogue: turns.join('\n') },
    { title: 'A better habit', dialogue: turns.map((line) => line.replace('[curious]', '[warm]')).join('\n') },
    { title: 'Until next time', dialogue: turns.join('\n') + '\nSophie: This is a game-changer for the whole team.' },
  ],
};

const pcm = Buffer.alloc(24_000 * 2 * 15);
for (let i = 0; i < pcm.length / 2; i++) pcm.writeInt16LE(Math.round(4200 * Math.sin(i / 20)), i * 2);

function provider(payload) {
  return Response.json({
    candidates: [{ content: { parts: [{ text: JSON.stringify(payload) }] }, finishReason: 'STOP' }],
    usageMetadata: { promptTokenCount: 500, candidatesTokenCount: 160, thoughtsTokenCount: 120 },
  });
}

async function makeEpisodeFixture(t, first, repair) {
  const calls = [], voiced = [];
  const studio = await makeStudio({
    dir: await directory(t), config: { ...config, studio: { ...config.studio, maxSearchQueries: 0 } },
    mock: false, apiKey: 'local-fixture', geminiFetcher: async (_url, request) => {
      calls.push(JSON.parse(request.body));
      if (calls.length === 1 && typeof first === 'string') return Response.json({
        candidates: [{ content: { parts: [{ text: first }] }, finishReason: 'MAX_TOKENS' }],
        usageMetadata: { promptTokenCount: 500, candidatesTokenCount: 1000, thoughtsTokenCount: 200 },
      });
      return provider(calls.length === 1 ? first : await repair(calls.length));
    },
    ttsFetcher: async (_url, request) => {
      voiced.push(JSON.parse(request.body));
      return Response.json({ candidates: [{ content: { parts: [
        { inlineData: { mimeType: 'audio/L16;rate=24000', data: pcm.toString('base64') } },
      ] } }], usageMetadata: { promptTokenCount: 25, candidatesTokenCount: 375 } });
    },
  });
  await studio.agent.propose('main', { title: 'One shared page', summary: 'Help a small team stay in sync.', hosts: ['Sophie', 'Mark'], minutes: 1 });
  const card = studio.snapshot().chats.main.messages.find((item) => item.kind === 'plan');
  const { slug } = await studio.action({ type: 'create', id: card.id });
  await studio.episodes.wait();
  return { studio, slug, calls, voiced };
}

test('too many cues are fixed locally and a worse targeted rewrite cannot fail a voiceable episode', async (t) => {
  const initial = validateDialogue(recordedDraft, ['Sophie', 'Mark']);
  assert.ok(initial.soft.filter((issue) => /cues/.test(issue)).length >= 2);
  assert.equal(validateDialogue(repairDialogue(recordedDraft), ['Sophie', 'Mark']).hard.length, 0);
  const { studio, slug, calls, voiced } = await makeEpisodeFixture(t, recordedDraft, () => ({
    segments: [{ index: 2, title: 'Until next time', dialogue: 'Unapproved: Read https://example.org/ aloud.' }],
  }));
  const state = studio.snapshot();
  assert.equal(state.jobs[slug].status, 'ready', state.jobs[slug].error);
  assert.equal(voiced.length, 3);
  const target = JSON.parse(calls[1].contents[0].parts[0].text);
  assert.deepEqual(target.targets.map(({ index }) => index), [2]);
  assert.equal(target.targets[0].segment.title, 'Until next time');
  assert.ok(calls.every((call) => call.generationConfig.thinkingConfig.thinkingLevel === 'LOW'));
  assert.ok(calls.every((call) => call.generationConfig.maxOutputTokens <= scriptBudget(1).draft));
  const files = await readdir(studio.episodes.pathFor(slug));
  assert.ok(files.includes('research.json') && files.includes('draft-0001.json') && files.includes('draft-0002.json') && files.includes('draft-selected.json'));
  assert.match(state.creations.find((ep) => ep.slug === slug).transcript, /Sam, what would happen/);
});

test('a hard-invalid first draft can be voiced after a repair with only soft issues', async (t) => {
  const initial = structuredClone(recordedDraft);
  initial.segments[1].dialogue = 'Unknown: Read `example code` aloud.';
  const patch = { index: 1, title: 'Try one change',
    dialogue: 'Sophie: This is a game-changer for your next team discussion. Mark: It helps when someone takes ownership of the notes.' };
  const { studio, slug, calls, voiced } = await makeEpisodeFixture(t, initial, () => ({ segments: [patch] }));
  assert.equal(studio.snapshot().jobs[slug].status, 'ready');
  assert.equal(voiced.length, 3);
  assert.equal(calls.length, 2);
  assert.ok(betterDialogue({ hard: [], soft: ['cadence', 'cues'], spokenWords: 100 },
    { hard: ['unsafe'], soft: [], spokenWords: 105 }, 105));
  assert.match(repairDialogue({ segments: [patch] }).segments[0].dialogue, /discussion\.\nMark:/);
});

test('hard failure exposes measured cost and retry repairs saved work without asking for a new draft', async (t) => {
  const first = structuredClone(recordedDraft);
  first.segments[1].dialogue = 'Unknown: Read `example code` aloud.';
  const { studio, slug, calls } = await makeEpisodeFixture(t, first, (attempt) => ({
    segments: [{ index: 1, title: 'Try one change', dialogue: attempt === 2
      ? 'Unknown: Read https://example.com aloud.'
      : 'Sophie: The shared page gives us a consistent place to start.' }],
  }));
  let job = studio.snapshot().jobs[slug];
  assert.equal(job.status, 'failed');
  assert.match(job.error, /saved your research and draft/);
  assert.ok(job.cost.usd > 0);
  await studio.action({ type: 'retry-job', id: slug });
  await studio.episodes.wait();
  job = studio.snapshot().jobs[slug];
  assert.equal(job.status, 'ready', job.error);
  assert.equal(calls.length, 3);
  assert.match(JSON.stringify(calls[2].contents), /targets/);
});

test('an output-capped first attempt keeps the partial text for its one repair', async (t) => {
  const fragment = '{"summary":"A useful opening thought.","segments":[';
  const { studio, slug, calls } = await makeEpisodeFixture(t, fragment, () => ({
    segments: recordedDraft.segments.map((item, index) => ({ ...item, index })),
  }));
  assert.equal(studio.snapshot().jobs[slug].status, 'ready');
  assert.equal(calls.length, 2);
  const input = JSON.parse(calls[1].contents[0].parts[0].text);
  assert.equal(input.incompleteFirstDraft, fragment);
  const initial = JSON.parse(await readFile(join(studio.episodes.pathFor(slug), 'draft-0001.json'), 'utf8'));
  assert.equal(initial.raw, fragment);
});

test('chat and notes share inert DOM Markdown with lists, links, emphasis and inline code', () => {
  class Node {
    constructor(tag, value) { this.tag = tag; this.value = value; this.children = []; this.attrs = {}; }
    append(...children) { this.children.push(...children); }
    setAttribute(key, value) { this.attrs[key] = value; }
  }
  const document = { createElement: (tag) => new Node(tag), createTextNode: (value) => new Node('#text', value) };
  const root = renderMarkdown('**Travel:** *a city break* with `notes`.\n\n- First\n- Second\n\n1. Go\n2. Return\n\n[Site](https://example.com/) [Unsafe](javascript:alert%281%29)\n\n<img src=x onerror=hi>', document, (source, options) => Lexer.lex(source, options));
  const flat = (node) => [node, ...node.children.flatMap(flat)];
  const nodes = flat(root);
  for (const tag of ['p', 'strong', 'em', 'code', 'ul', 'ol', 'li', 'a']) assert.ok(nodes.some((node) => node.tag === tag), tag);
  assert.equal(nodes.filter((node) => node.tag === 'a').length, 1);
  assert.equal(nodes.find((node) => node.tag === 'a').attrs.href, 'https://example.com/');
  assert.ok(nodes.every((node) => node.tag !== 'img'));
  assert.deepEqual(childNodes('Pod Studio', false, 0, undefined, null, [root]), ['Pod Studio', root]);
});

test('the shell and navigation explicitly bound grid and flex content to the viewport', async () => {
  const css = await readFile(new URL('../studio/style.css', import.meta.url), 'utf8');
  assert.match(css, /^\.shell\s*\{[^}]*grid-template-rows:\s*minmax\(0,\s*1fr\)/m);
  assert.match(css, /^\.navigation\s*\{[^}]*min-height:\s*0;[^}]*overflow:\s*auto/m);
  assert.match(css, /^\.dock\s*\{[^}]*flex:\s*none;/m);
});

test('live starter plans use the same structured schema and make the booking or follow-up specific', async (t) => {
  const seen = [];
  const studio = await makeStudio({
    dir: await directory(t), config, mock: false, apiKey: 'local-fixture',
    publicShow: async () => ({ title: 'Walk Notes', url: 'https://example.com/series', episodes: [{ title: 'One river crossing', description: 'Starts with a short scene.' }] }),
    geminiFetcher: async (_url, request) => {
      const item = JSON.parse(request.body);
      seen.push(item);
      if (item.generationConfig.responseJsonSchema.properties.accommodation) return provider({
        place: 'Copenhagen', dates: '14–17 March 2027', travellers: 'two travellers', accommodation: 'Harbour Lantern Hotel',
      });
      const brief = JSON.parse(item.contents[0].parts[0].text).brief;
      const selection = brief.accommodation ? ['Three days around the Harbour Lantern', 'Use Harbour Lantern Hotel as a base for two travellers in Copenhagen on 14–17 March 2027.']
        : brief.requestedAngle ? ['Why shared pages need an owner', 'Build on the habit of writing notes and explain the cost of nobody keeping them current.']
          : brief.show ? ['A walk under the railway', 'Open on a short scene, then follow the history of old bridges.']
            : ['Your rail strike and cycling briefing', 'Look at the impact of rail strikes and weather for cycling.'];
      return provider({ title: selection[0], summary: selection[1], minutes: 5, hosts: ['Sophie'], segments: [
        { title: 'First useful detail', summary: selection[1], hosts: ['Sophie'], targetSeconds: 120 },
        { title: 'What to do next', summary: 'Choose one practical option from the evidence.', hosts: ['Sophie'], targetSeconds: 120 },
      ] });
    },
  });
  const { id } = await studio.action({ type: 'chat-new', title: 'Travel', flow: 'travel' });
  await studio.store.change((state) => {
    state.published.push({ slug: 'notes-episode', title: 'Everyday team habits', summary: 'Team notes need an owner.', duration: 45, chapters: [], date: new Date().toISOString() });
  });
  const dir = join(studio.episodes.pathFor('placeholder'), '..', '..');
  const booking = await attachmentStore(dir).save([{ name: 'booking.txt', data: Buffer.from('Harbour Lantern Hotel, Copenhagen, 14–17 March 2027. Two travellers.').toString('base64') }]);
  await studio.store.change((state) => state.chats[id].messages.push({ role: 'user', kind: 'text', text: 'Here is the booking', files: booking }));
  await studio.action({ type: 'flow', chatId: id, flow: 'travel', minutes: 3 });
  await studio.action({ type: 'flow', flow: 'favourite', slug: 'notes-episode', topic: 'who owns the notes', minutes: 4 });
  await studio.action({ type: 'flow', flow: 'show', url: 'https://example.com/series', topic: 'Bridges', minutes: 3 });
  await studio.action({ type: 'flow', flow: 'daily', topic: 'Rail strikes and cycling', place: 'York', minutes: 3 });
  const travel = studio.snapshot().chats[id].messages.find((item) => item.kind === 'plan').plan;
  assert.match(travel.title, /Harbour Lantern/);
  assert.match(travel.angle, /two travellers.*14–17 March 2027/);
  assert.equal(travel.minutes, 3);
  assert.ok(travel.segments.every((part) => part.summary));
  const plans = studio.snapshot().chats.main.messages.filter((item) => item.kind === 'plan').map((item) => item.plan);
  assert.deepEqual(plans.map((item) => item.title), ['Why shared pages need an owner', 'A walk under the railway', 'Your rail strike and cycling briefing']);
  assert.equal(seen.filter((item) => item.generationConfig.responseJsonSchema.properties.segments).length, 4);
});

test('routine and episode revisions replace only the intended pending cards and reject stale requests', async (t) => {
  const studio = await makeStudio({ dir: await directory(t), config, mock: true });
  let messages = await send(studio, 'Every weekday at 7am make me a 4 minute podcast about architecture and add it to my feed automatically.');
  const original = messages.find((item) => item.kind === 'confirmation');
  messages = await send(studio, 'I want to call you Elm');
  const rename = messages.filter((item) => item.kind === 'confirmation').at(-1);
  messages = await send(studio, 'Actually make that 6:30 and skip Fridays.');
  const changed = messages.filter((item) => item.kind === 'confirmation').at(-1);
  assert.equal(messages.find((item) => item.id === original.id).replaced, true);
  assert.equal(messages.find((item) => item.id === rename.id).replaced, undefined);
  assert.match(JSON.stringify(changed.preview.details), /Monday, Tuesday, Wednesday, Thursday.*06:30.*architecture.*4 minutes.*On/);
  await assert.rejects(studio.action({ type: 'tool-confirm', id: original.id }), /was replaced/);
  await studio.action({ type: 'tool-confirm', id: rename.id });
  await studio.action({ type: 'tool-confirm', id: changed.id, autoPublish: false });
  assert.equal(studio.snapshot().routines.length, 1);
  await studio.agent.propose('main', { title: 'A quiet city', minutes: 5 });
  await studio.agent.propose('main', { title: 'The high street', minutes: 3 });
  const cards = studio.snapshot().chats.main.messages.filter((item) => item.kind === 'plan');
  messages = await send(studio, 'Make it 2 minutes.', { targetPlan: cards[0].id });
  assert.equal(messages.find((item) => item.id === cards[0].id).replaced, true);
  assert.equal(messages.find((item) => item.id === cards[1].id).replaced, undefined);
  assert.equal(messages.filter((item) => item.kind === 'plan').at(-1).plan.minutes, 2);
  await assert.rejects(studio.action({ type: 'create', id: cards[0].id }), /was replaced/);
});

test('sources exclude HTTP and branded error pages, decode entities and use PDF filenames', async () => {
  const result = await resolveSources([
    { url: 'https://stats.example.org/GenericErrorPage.htm' }, { url: 'https://stats.example.org/another-failure' },
    { url: 'https://docs.example.org/racing/2027-race-classification.pdf' }, { url: 'https://example.org/good' },
  ], {
    fetchPage: async (url) => {
      if (url.endsWith('.pdf')) return { url, status: 206, contentType: 'application/pdf', text: '%PDF' };
      if (url.endsWith('GenericErrorPage.htm')) return { url, status: 200, text: '<title>Stats &bull; Erreur</title>' };
      if (url.endsWith('another-failure')) return { url, status: 404, text: '<title>Report &amp; programme</title>' };
      return { url, status: 200, text: '<title>Race &amp; Programme &bull; Results</title>' };
    },
  });
  assert.deepEqual(result.map((item) => item.title), ['2027 race classification', 'Race & Programme • Results']);
});

test('takeaways stop on word or sentence boundaries and estimates share the episode budgets', () => {
  const first = 'Start with a practical test.';
  const second = 'Check the seating area, accessibility and timetable before choosing a location for the recording.';
  const normalized = shortTakeaways([first + ' ' + second, second], 45);
  assert.equal(normalized[0], first);
  assert.ok(normalized[1].endsWith('…'));
  assert.ok(second.startsWith(normalized[1].slice(0, -1) + ' '));
  const estimate = planCost(config, 3, false);
  assert.ok(estimate.withRepairUsd > estimate.usd);
  assert.ok(scriptBudget(3).draft < 3500);
});
