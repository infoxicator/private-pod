import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Lexer } from 'marked';
import { childNodes, renderMarkdown } from '../studio/markdown.mjs';
import { makeStudio } from '../cli/studio/index.mjs';
import { attachmentStore } from '../cli/studio/agent.mjs';
import { betterDialogue, repairDialogue, shortTakeaways, validateDialogue } from '../cli/studio/editorial.mjs';
import { planCost, scriptBudget, tokenGuard } from '../cli/studio/costs.mjs';
import { groundedResearch, resolveSources } from '../cli/studio/research.mjs';
import { makeGemini, textPart, turn } from '../cli/studio/gemini.mjs';
import { planOf } from '../cli/studio/episodes.mjs';
import { fakeGemini } from '../test-support/gemini.mjs';

const config = { author: 'Sam Example', ttsModel: 'gemini-3.8-flash-tts', studio: { model: 'gemini-3-test', timeZone: 'Europe/London', prices: { 'gemini-3-test': [3, 15, 0.15] } } };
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


async function makeEpisodeFixture(t, first, repair) {
  const calls = [], voiced = [];
  const studio = await makeStudio({
    dir: await directory(t), config: { ...config, studio: { ...config.studio, maxSearchQueries: 0 } },
    mock: false, apiKey: 'local-fixture', geminiFetcher: async (_url, request) => {
      const body = JSON.parse(request.body);
      calls.push(body);
      if (typeof first === 'function') return first(body, calls.length);
      return fakeGemini(body, { value: calls.length === 1 ? first : await repair(calls.length), thinking: 1200, answer: 990 });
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
  assert.ok(calls.every((call) => call.generationConfig.maxOutputTokens >= tokenGuard(scriptBudget(1).expected)));
  const files = await readdir(studio.episodes.pathFor(slug));
  assert.ok(files.includes('research.json') && files.includes('draft-0001.json') && files.includes('draft-0002.json') && files.includes('draft-selected.json'));
  const episode = state.creations.find((ep) => ep.slug === slug);
  assert.match(episode.transcript, /Sam, what would happen/);
  assert.equal(episode.webSearch, 'off');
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

test('two capped first responses lead to a whole new draft with notes and greeting', async (t) => {
  const fragment = '{"summary":"A useful opening thought.","segments":[' + 'incomplete '.repeat(80);
  const { studio, slug, calls } = await makeEpisodeFixture(t, (body, attempt) => attempt <= 2
    ? fakeGemini(body, { text: fragment, thinking: 1500, answer: 18000 })
    : fakeGemini(body, { value: recordedDraft }));
  assert.equal(studio.snapshot().jobs[slug].status, 'ready');
  assert.equal(calls.length, 3);
  assert.equal(calls[1].generationConfig.maxOutputTokens, calls[0].generationConfig.maxOutputTokens * 2);
  for (const call of calls) assert.ok(call.generationConfig.responseJsonSchema.required.includes('takeaways'));
  assert.match(calls[2].contents[0].parts[0].text, /complete new draft.*opening greeting/);
  const initial = JSON.parse(await readFile(join(studio.episodes.pathFor(slug), 'draft-0001.json'), 'utf8'));
  assert.match(initial.raw, /useful opening thought/);
  const ep = studio.snapshot().creations.find((item) => item.slug === slug);
  assert.match(ep.notes, /## Takeaways/);
  assert.match(ep.transcript, /Sam, what would happen/);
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
      if (item.generationConfig.responseJsonSchema.properties.accommodation) return fakeGemini(item, { value: {
        place: 'Copenhagen', dates: '14–17 March 2027', travellers: 'two travellers', accommodation: 'Harbour Lantern Hotel',
      } });
      const brief = JSON.parse(item.contents[0].parts[0].text).brief;
      const selection = brief.accommodation ? ['Three days around the Harbour Lantern', 'Use Harbour Lantern Hotel as a base for two travellers in Copenhagen on 14–17 March 2027.']
        : brief.requestedAngle ? ['Why shared pages need an owner', 'Build on the habit of writing notes and explain the cost of nobody keeping them current.']
          : brief.show ? ['A walk under the railway', 'Open on a short scene, then follow the history of old bridges.']
            : ['Your rail strike and cycling briefing', 'Look at the impact of rail strikes and weather for cycling.'];
      return fakeGemini(item, { value: { title: selection[0], summary: selection[1], minutes: 5, hosts: ['Sophie'], segments: [
        { title: 'First useful detail', summary: selection[1], hosts: ['Sophie'], targetSeconds: 120 },
        { title: 'What to do next', summary: 'Choose one practical option from the evidence.', hosts: ['Sophie'], targetSeconds: 120 },
      ] } });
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
  assert.ok(scriptBudget(3).expected < 3500);
  assert.ok(tokenGuard(scriptBudget(3).expected) >= 8000);
});

test('thinking and answer tokens share a limit, and truncation doubles that limit exactly once', async () => {
  const caps = [], metered = [];
  const gemini = makeGemini({
    key: 'fixture', model: 'gemini-3-test',
    fetcher: async (_, { body }) => {
      const request = JSON.parse(body);
      caps.push(request.generationConfig.maxOutputTokens);
      return fakeGemini(request, {
        text: 'An evidence-based response that takes time to write.'.repeat(70),
        thinking: caps.length === 1 ? 1158 : 956,
        answer: 1083,
      });
    },
    onUsage: (_model, usage) => metered.push([usage.thoughtsTokenCount, usage.candidatesTokenCount]),
  });
  const response = await gemini({ contents: [turn('user', textPart('Give me a short public research brief.'))], quick: true, maxOutputTokens: 1500 });
  assert.equal(response.finish, 'STOP');
  assert.deepEqual(caps, [1500, 3000]);
  assert.deepEqual(metered, [[1158, 342], [956, 1083]]);
});

test('grounded research can keep a capped answer when the citations are usable', async () => {
  const caps = [];
  const gemini = makeGemini({
    key: 'fixture', model: 'gemini-3-test',
    fetcher: async (_, { body }) => {
      const request = JSON.parse(body);
      caps.push(request.generationConfig.maxOutputTokens);
      return fakeGemini(request, {
        text: 'The town reopened its library on Saturday. It will host weekend workshops.'.repeat(20),
        thinking: 956, answer: 5000,
        grounding: { webSearchQueries: ['library reopening'], groundingChunks: [
          { web: { uri: 'https://example.com/library', title: 'Library' } },
        ] },
      });
    },
  });
  const result = await groundedResearch(gemini, 'Latest library update', {
    requireSources: true, quick: true, maxOutputTokens: 1500,
    fetchPage: async (url) => ({ url, text: '<title>Library reopening notice</title>' }),
  });
  assert.deepEqual(caps, [1500, 3000]);
  assert.equal(result.finish, 'MAX_TOKENS');
  assert.match(result.text, /reopened its library/);
  assert.deepEqual(result.sources, [{ title: 'Library reopening notice', url: 'https://example.com/library' }]);
});

test('failed research blocks writing, and Retry uses newly verified facts and citations', async (t) => {
  const requests = [];
  let researchCalls = 0;
  const sourceUrl = 'https://docs.example.com/new-rail-timetable';
  const newFact = 'The first weekend service leaves at ten.';
  const usable = { summary: 'What the new timetable changes for weekend travellers.', takeaways: ['Check the first departure.'], segments: [
    { title: 'The first train', dialogue: 'Sophie [warm]: Sam, the first weekend service now leaves the station at ten.' },
    { title: 'Before you go', dialogue: 'Sophie: Check the departure board before setting out. Thanks for listening, Sam.' },
  ] };
  const studio = await makeStudio({
    dir: await directory(t), config: { ...config, studio: { ...config.studio, maxSearchQueries: 1 } },
    mock: false, apiKey: 'local-fixture', sourceFetcher: async (url) => ({ url, text: '<title>New weekend timetable</title>' }),
    geminiFetcher: async (_url, request) => {
      const body = JSON.parse(request.body);
      requests.push(body);
      if (body.tools?.some((tool) => tool.googleSearch)) {
        researchCalls++;
        return researchCalls <= 2 ? fakeGemini(body, {
          text: 'No verified facts in this attempt.', thinking: body.generationConfig.maxOutputTokens + 5,
          grounding: { webSearchQueries: ['weekend timetable'] },
        }) : fakeGemini(body, {
          text: newFact, thinking: 956, answer: 1083,
          grounding: { webSearchQueries: ['weekend timetable'], groundingChunks: [{ web: { uri: sourceUrl } }] },
        });
      }
      if (!body.generationConfig.responseJsonSchema) {
        return fakeGemini(body, { text: 'Focus on the latest weekend timetable.', thinking: 1158, answer: 920 });
      }
      return fakeGemini(body, { value: usable, thinking: 1300, answer: 1000 });
    },
    ttsFetcher: async () => Response.json({ candidates: [{ content: { parts: [
      { inlineData: { mimeType: 'audio/L16;rate=24000', data: pcm.toString('base64') } },
    ] } }] }),
  });
  await studio.agent.propose('main', { title: 'The weekend timetable', summary: 'Recent local news.', hosts: ['Sophie'], minutes: 1 },
    { previous: 'Older timetables are out of date.' });
  const plan = studio.snapshot().chats.main.messages.find((item) => item.kind === 'plan');
  const { slug } = await studio.action({ type: 'create', id: plan.id });
  await studio.episodes.wait();
  const failed = studio.snapshot().jobs[slug];
  assert.equal(failed.stage, 'Researching');
  assert.equal(failed.status, 'failed');
  assert.match(failed.error, /Retry will run the lookup again before writing/);
  assert.equal(failed.cost.searches, 2);
  assert.ok(!requests.some((body) => body.generationConfig.responseJsonSchema));
  assert.deepEqual(requests.map((item) => item.generationConfig.maxOutputTokens), [8000, 9000, 18000]);
  const folder = studio.episodes.pathFor(slug);
  await assert.rejects(readFile(join(folder, 'research-web.json')), { code: 'ENOENT' });
  const legacy = { text: 'The previous web lookup was interrupted or unavailable.', sources: [] };
  await writeFile(join(folder, 'research.json'), JSON.stringify(legacy));
  await writeFile(join(folder, 'draft-selected.json'), JSON.stringify(recordedDraft));
  await writeFile(join(folder, 'voice-0.wav'), 'Old unverified audio');
  await studio.action({ type: 'retry-job', id: slug });
  await studio.episodes.wait();
  const ready = studio.snapshot();
  assert.equal(ready.jobs[slug].status, 'ready', ready.jobs[slug].error);
  assert.equal(researchCalls, 3);
  assert.equal(requests.length, 5);
  assert.ok(requests[4].contents[0].parts[0].text.includes(newFact));
  const episode = ready.creations.find((item) => item.slug === slug);
  assert.equal(episode.webSearch, 'on');
  assert.match(episode.transcript, /service now leaves the station at ten/);
  assert.deepEqual(episode.sources, [{ title: 'New weekend timetable', url: sourceUrl }]);
  assert.equal(await readFile(join(folder, 'unverified-writing', 'voice-0.wav'), 'utf8'), 'Old unverified audio');
});

test('chapter hosts are limited to the hosts selected for the episode', () => {
  const plan = planOf({
    hosts: ['Sophie', 'Claire'], segments: [
      { title: 'Opening', hosts: ['Sophie', 'Mark'] },
      { title: 'Closing', hosts: ['Mark'] },
    ],
  });
  assert.deepEqual(plan.segments.map((chapter) => chapter.hosts), [['Sophie'], ['Sophie', 'Claire']]);
  const solo = planOf({ hosts: ['Mark'], segments: [{ title: 'Opening', hosts: ['Sophie', 'Mark'] }] });
  assert.deepEqual(solo.segments[0].hosts, ['Mark']);
});

test('a planning-only chat uses low thinking, defers web research and makes no recap call', async (t) => {
  const requests = [];
  const studio = await makeStudio({
    dir: await directory(t), config, mock: false, apiKey: 'fixture',
    geminiFetcher: async (_url, options) => {
      const body = JSON.parse(options.body);
      requests.push(body);
      const call = requests.length === 1 ? { name: 'web_search', args: { query: 'news' } }
        : { name: 'propose_episode', args: {
          title: 'The weekend timetable', summary: 'A brief guide to local transport.', minutes: 3, hosts: ['Sophie'],
          segments: [{ title: 'First departures', summary: 'Explain what changed.', targetSeconds: 180, hosts: ['Sophie', 'Mark'] }],
        } };
      return fakeGemini(body, {
        stream: true, functionCall: call,
        grounding: { groundingChunks: [{ web: { uri: 'https://example.com/unrequested' } }] },
      });
    },
  });
  const messages = await send(studio, 'Make a three-minute podcast about the weekend timetable');
  assert.equal(requests.length, 2);
  assert.ok(requests.every((request) => request.generationConfig.thinkingConfig.thinkingLevel === 'LOW'));
  assert.match(JSON.stringify(requests[1].contents.at(-1)), /researches it after approval/);
  assert.ok(messages.some((message) => message.kind === 'plan'));
  assert.ok(messages.filter((message) => message.role === 'assistant').every((message) => !message.sources?.length));
});

test('a routine missing publish access can be confirmed without auto-add', async (t) => {
  let count = 0;
  const studio = await makeStudio({
    dir: await directory(t), config, mock: false, apiKey: 'fixture',
    geminiFetcher: async (_url, options) => fakeGemini(JSON.parse(options.body), ++count === 1 ? {
      stream: true, functionCall: { name: 'propose_routine', args: {
        title: 'Travel notes', topic: 'A short guide to rail travel', days: [1, 2, 3, 4], time: '06:30',
        zone: 'Europe/London', minutes: 3, autoPublish: true,
      } },
    } : { stream: true, text: 'The card is ready.' }),
  });
  const messages = await send(studio, 'Make a podcast routine about rail travel and add it to my feed');
  const preview = messages.find((item) => item.kind === 'confirmation');
  assert.match(preview.preview.blocked, /Turn off “Add to my feed automatically”/);
  assert.match(messages.at(-1).text, /6:30 Monday to Thursday/);
  await assert.rejects(studio.action({ type: 'tool-confirm', id: preview.id }), /Turn off/);
  await studio.action({ type: 'tool-confirm', id: preview.id, autoPublish: false });
  assert.equal(studio.snapshot().routines[0].autoPublish, false);
});

test('source selection drops opaque video ids and verifies the original repository behind a mirror', async () => {
  const genuine = 'https://github.com/sample-org/light-browser';
  const links = [
    { url: 'https://www.youtube.com/shorts/XnoFEO7peEs?cbrd=1' },
    { url: 'https://gitcode.com/gh_mirrors/li/light-browser/tree/483a075' },
    { url: 'https://www.swift.org/blog/new-release/' },
  ];
  const fetches = [];
  const result = await resolveSources(links, {
    fetchPage: async (url) => {
      fetches.push(url);
      if (url.includes('youtube')) return { url, text: '<title>XnoFEO7peEs</title>' };
      if (url.includes('gitcode')) return { url, text: '<title>sample-org/light-browser - AtomGit</title>' };
      if (url === genuine) return { url, text: '<title>GitHub - sample-org/light-browser</title>' };
      return { url, text: '<title>www.swift.org</title>' };
    },
  });
  assert.ok(fetches.includes(genuine));
  assert.deepEqual(result, [
    { url: genuine, title: 'GitHub - sample-org/light-browser' },
    { url: 'https://www.swift.org/blog/new-release/', title: 'New release' },
  ]);
});
