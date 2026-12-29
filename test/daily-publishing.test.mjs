import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { dispatchDailyWorkflow } from '../kody-package/src/dispatch-core.js';
import { fetchKodyInbox } from '../cli/kody.mjs';
import { reconcilePublishedDaily } from '../cli/daily.mjs';
import { run } from '../cli/system.mjs';
import { runDailySchedule } from '../worker/src/scheduler.ts';
import worker from '../worker/src/index.ts';

const pod = new URL('../bin/pod.mjs', import.meta.url).pathname;
const workflowFile = new URL('../.github/workflows/daily-podcast.yml', import.meta.url).pathname;
const noSleep = async () => {};

function fakeR2(initial = {}) {
  const store = new Map(
    Object.entries(initial).map(([key, value]) => [
      key,
      typeof value === 'string' ? value : JSON.stringify(value),
    ]),
  );
  return {
    store,
    async get(key) {
      if (!store.has(key)) return null;
      const body = store.get(key);
      return {
        key,
        size: body.length,
        etag: 'test-etag',
        httpEtag: '"test-etag"',
        uploaded: new Date('2026-12-29T06:20:00Z'),
        body,
        async text() {
          return body;
        },
      };
    },
    async head(key) {
      if (!store.has(key)) return null;
      const body = store.get(key);
      return {
        key,
        size: body.length,
        etag: 'test-etag',
        httpEtag: '"test-etag"',
        uploaded: new Date('2026-12-29T06:20:00Z'),
      };
    },
    async put(key, value) {
      store.set(key, typeof value === 'string' ? value : String(value));
    },
  };
}

function jsonResponse(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

// ---------------------------------------------------------------------------
// 1. Kody trigger-publish reconciliation (D1 overload before/after dispatch,
//    concurrent triggers, duplicate triggers, transient GitHub retries)
// ---------------------------------------------------------------------------

test('Kody dispatch-core: transient D1 overload BEFORE dispatch safely dispatches on reconciled retry', async () => {
  // Simulates 29 Dec 07:15:35: prior Kody run failed with D1_ERROR before calling GitHub,
  // so GitHub has only yesterday's run and zero runs after 07:15:30Z.
  const calls = [];
  const fetcher = async (url, init) => {
    calls.push({ method: init.method, url, body: init.body ? JSON.parse(init.body) : null });
    if (init.method === 'GET') {
      return jsonResponse({
        workflow_runs: [
          { id: 52245719419, status: 'completed', conclusion: 'success', event: 'workflow_dispatch', created_at: '2026-12-28T07:11:55Z' },
        ],
      });
    }
    return new Response(null, { status: 204 });
  };

  const result = await dispatchDailyWorkflow(
    { date: '2026-12-29', cast: 'bots', force: false, reconcileSince: '2026-12-29T07:15:30Z' },
    { fetcher, sleep: noSleep, now: () => Date.parse('2026-12-29T07:16:30Z') },
  );

  assert.equal(result.ok, true);
  assert.equal(result.dispatched, true);
  assert.equal(result.status, 'dispatched');
  assert.equal(calls.length, 2);
  assert.equal(calls[0].method, 'GET');
  assert.equal(calls[1].method, 'POST');
  assert.deepEqual(calls[1].body, {
    ref: 'main',
    inputs: { date: '2026-12-29', cast: 'bots', force: 'false', dry_run: 'false' },
  });
});

test('Kody dispatch-core: transient D1 overload AFTER dispatch reconciles existing run without duplicating', async () => {
  // Simulates uncertain side effect: prior Kody run dispatched GitHub at 07:15:36Z,
  // then failed with D1_ERROR while persisting the Kody run record.
  let postCount = 0;
  const fetcher = async (_url, init) => {
    if (init.method === 'GET') {
      return jsonResponse({
        workflow_runs: [
          {
            id: 52493352051,
            status: 'completed',
            conclusion: 'success',
            event: 'workflow_dispatch',
            created_at: '2026-12-29T07:15:36Z',
            html_url: 'https://github.com/infoxicator/private-pod/actions/runs/52493352051',
          },
        ],
      });
    }
    postCount++;
    return new Response(null, { status: 204 });
  };

  const result = await dispatchDailyWorkflow(
    { date: '2026-12-29', cast: 'bots', force: false, reconcileSince: '2026-12-29T07:15:30Z' },
    { fetcher, sleep: noSleep, now: () => Date.parse('2026-12-29T07:20:00Z') },
  );

  assert.equal(result.ok, true);
  assert.equal(result.dispatched, false);
  assert.equal(result.status, 'reconciled_existing_run');
  assert.equal(result.existingRun.id, 52493352051);
  assert.equal(postCount, 0);
});

test('Kody dispatch-core: concurrent trigger skips when a workflow run is already queued or in progress', async () => {
  let postCount = 0;
  const fetcher = async (_url, init) => {
    if (init.method === 'GET') {
      return jsonResponse({
        workflow_runs: [
          { id: 9001, status: 'in_progress', conclusion: null, event: 'workflow_dispatch', created_at: '2026-12-29T06:20:02Z' },
        ],
      });
    }
    postCount++;
    return new Response(null, { status: 204 });
  };

  const result = await dispatchDailyWorkflow(
    { date: '2026-12-29', cast: 'bots', force: false },
    { fetcher, sleep: noSleep, now: () => Date.parse('2026-12-29T06:20:30Z') },
  );

  assert.equal(result.dispatched, false);
  assert.equal(result.status, 'already_running');
  assert.equal(result.existingRun.id, 9001);
  assert.equal(postCount, 0);
});

test('Kody dispatch-core: duplicate trigger within recent cooldown skips without re-dispatching', async () => {
  let postCount = 0;
  const fetcher = async (_url, init) => {
    if (init.method === 'GET') {
      return jsonResponse({
        workflow_runs: [
          { id: 9002, status: 'completed', conclusion: 'success', event: 'workflow_dispatch', created_at: '2026-12-29T06:20:02Z' },
        ],
      });
    }
    postCount++;
    return new Response(null, { status: 204 });
  };

  const result = await dispatchDailyWorkflow(
    { date: '2026-12-29', cast: 'bots', force: false },
    { fetcher, sleep: noSleep, now: () => Date.parse('2026-12-29T06:25:00Z') },
  );

  assert.equal(result.dispatched, false);
  assert.equal(result.status, 'already_dispatched_recently');
  assert.equal(postCount, 0);
});

test('Kody dispatch-core: ambiguous 502 error reconciles before retry and avoids duplicate dispatch if run appeared', async () => {
  let getCount = 0;
  let postCount = 0;
  const fetcher = async (_url, init) => {
    if (init.method === 'GET') {
      getCount++;
      // First GET (pre-dispatch): empty. Second GET (pre-retry after 502): run actually landed!
      return jsonResponse({
        workflow_runs: getCount === 1
          ? []
          : [{ id: 9003, status: 'queued', conclusion: null, event: 'workflow_dispatch', created_at: '2026-12-29T06:20:01Z' }],
      });
    }
    postCount++;
    return new Response('Bad Gateway', { status: 502 });
  };

  const result = await dispatchDailyWorkflow(
    { date: '2026-12-29', cast: 'bots', force: false },
    { fetcher, sleep: noSleep, now: () => Date.parse('2026-12-29T06:20:00Z') },
  );

  assert.equal(result.ok, true);
  assert.equal(result.dispatched, false);
  assert.equal(result.status, 'reconciled_after_error');
  assert.equal(result.existingRun.id, 9003);
  assert.equal(postCount, 1);
});

// ---------------------------------------------------------------------------
// 2. cli/kody.mjs resilience (D1 overload retries & never masking D1 error as no_draft)
// ---------------------------------------------------------------------------

test('fetchKodyInbox retries transient D1 overload and succeeds when Kody recovers', async () => {
  let draftAttempts = 0;
  const fetcher = async (_url, init) => {
    const { query } = JSON.parse(init.body);
    if (query.includes('FROM drafts')) {
      draftAttempts++;
      if (draftAttempts < 2) {
        return jsonResponse({ error: { message: 'D1_ERROR: D1 DB is overloaded. Too many resources consumed within a 10 second window.' } }, 503);
      }
      return jsonResponse({
        rows: [{
          date: '2026-12-29',
          author_bot: 'chatgpt-dot',
          payload_json: JSON.stringify({ title: 'Recovered Draft', segments: [{ role: 'hook', chapter: 'none', script: 'Sophie: Hi.' }] }),
          updated_at: '2026-12-29T06:19:10Z',
        }],
      });
    }
    return jsonResponse({ rows: [] });
  };

  const bundle = await fetchKodyInbox({
    packageId: 'pkg-1',
    token: 'tok-1',
    date: '2026-12-29',
    fetcher,
    sleep: noSleep,
  });

  assert.equal(draftAttempts, 2);
  assert.equal(bundle.draft.title, 'Recovered Draft');
});

test('fetchKodyInbox propagates persistent D1 overload on drafts instead of silently masking as no_draft', async () => {
  let draftAttempts = 0;
  const fetcher = async (_url, init) => {
    const { query } = JSON.parse(init.body);
    if (query.includes('FROM drafts')) {
      draftAttempts++;
      return jsonResponse({ error: { message: 'D1_ERROR: D1 DB is overloaded. Too many resources consumed within a 10 second window.' } }, 503);
    }
    return jsonResponse({ rows: [] });
  };

  await assert.rejects(
    () => fetchKodyInbox({
      packageId: 'pkg-1',
      token: 'tok-1',
      date: '2026-12-29',
      fetcher,
      sleep: noSleep,
      maxAttempts: 3,
    }),
    /D1_ERROR/,
  );
  assert.equal(draftAttempts, 3);
});

// ---------------------------------------------------------------------------
// 3. Cloudflare Worker independent cloud scheduler (worker/src/scheduler.ts)
// ---------------------------------------------------------------------------

test('Cloudflare scheduler: already-published date skips immediately via R2 with zero GitHub calls', async () => {
  const bucket = fakeR2({
    'episodes.json': {
      episodes: [{ slug: '2026-12-29-daily', title: 'Private Title Secret', date: '2026-12-29T06:22:00Z' }],
      pendingDeletes: [],
    },
  });
  let githubCalls = 0;
  const fetcher = async (url) => {
    if (String(url).includes('api.github.com')) githubCalls++;
    if (String(url).includes('api.kody.codes')) {
      return jsonResponse({ rows: [{ date: '2026-12-29', author_bot: 'chatgpt-dot', updated_at: '2026-12-29T06:19:10Z' }] });
    }
    throw new Error(`Unexpected fetch: ${url}`);
  };

  const result = await runDailySchedule(
    {
      POD_BUCKET: bucket,
      GITHUB_DISPATCH_TOKEN: 'ghp_secret_token',
      KODY_API_TOKEN: 'kody_secret_token',
      KODY_PACKAGE_ID: 'pkg-1',
    },
    { fetcher, sleep: noSleep, now: () => new Date('2026-12-29T06:35:00Z') },
  );

  assert.equal(result.action, 'skipped');
  assert.equal(result.reason, 'already_published');
  assert.equal(githubCalls, 0);
});

test('Cloudflare scheduler: dispatches promptly when draft is ready and skips delayed/duplicate ticks', async () => {
  const bucket = fakeR2({ 'episodes.json': { episodes: [], pendingDeletes: [] } });
  const dispatchedBodies = [];
  const runs = [];
  const fetcher = async (url, init) => {
    const s = String(url);
    if (s.includes('api.kody.codes')) {
      return jsonResponse({ rows: [{ date: '2026-12-29', author_bot: 'chatgpt-dot', updated_at: '2026-12-29T06:19:10Z' }] });
    }
    if (s.includes('/runs')) {
      return jsonResponse({ workflow_runs: runs });
    }
    if (s.includes('/dispatches')) {
      dispatchedBodies.push(JSON.parse(init.body));
      runs.unshift({ id: 501, status: 'queued', conclusion: null, event: 'workflow_dispatch', created_at: '2026-12-29T06:20:01Z' });
      return new Response(null, { status: 204 });
    }
    throw new Error(`Unexpected fetch: ${url}`);
  };

  const env = {
    POD_BUCKET: bucket,
    GITHUB_DISPATCH_TOKEN: 'ghp_secret_token',
    KODY_API_TOKEN: 'kody_secret_token',
    KODY_PACKAGE_ID: 'pkg-1',
  };

  // Tick 1 at 06:20 UTC: dispatches promptly after 06:19 draft.
  const first = await runDailySchedule(env, { fetcher, sleep: noSleep, now: () => new Date('2026-12-29T06:20:00Z') });
  assert.equal(first.action, 'dispatched');
  assert.equal(first.reason, 'scheduled_publish');
  assert.equal(dispatchedBodies.length, 1);
  assert.deepEqual(dispatchedBodies[0], {
    ref: 'main',
    inputs: { date: '2026-12-29', cast: 'bots', force: 'false', dry_run: 'false' },
  });

  // Tick 2 (concurrent run still queued): skips cleanly.
  const concurrent = await runDailySchedule(env, { fetcher, sleep: noSleep, now: () => new Date('2026-12-29T06:21:00Z') });
  assert.equal(concurrent.action, 'skipped');
  assert.equal(concurrent.reason, 'already_running');
  assert.equal(dispatchedBodies.length, 1);

  // Run finishes and publishes to R2. Tick 3 at 06:35 UTC skips via R2 without touching GitHub.
  runs[0].status = 'completed';
  runs[0].conclusion = 'success';
  await bucket.put('episodes.json', JSON.stringify({
    episodes: [{ slug: '2026-12-29-daily', title: 'Published Show', date: '2026-12-29T06:21:30Z' }],
    pendingDeletes: [],
  }));
  const afterPublish = await runDailySchedule(env, { fetcher, sleep: noSleep, now: () => new Date('2026-12-29T06:35:00Z') });
  assert.equal(afterPublish.action, 'skipped');
  assert.equal(afterPublish.reason, 'already_published');
  assert.equal(dispatchedBodies.length, 1);
});

test('Cloudflare scheduler: missing draft skips before deadline and sends one redacted alert past deadline', async () => {
  const bucket = fakeR2({ 'episodes.json': { episodes: [], pendingDeletes: [] } });
  const alerts = [];
  let dispatchCalls = 0;
  const fetcher = async (url, init) => {
    const s = String(url);
    if (s.includes('api.kody.codes')) return jsonResponse({ rows: [] });
    if (s.includes('hooks.example.test')) {
      alerts.push(JSON.parse(init.body));
      return new Response('ok', { status: 200 });
    }
    if (s.includes('/dispatches')) dispatchCalls++;
    throw new Error(`Unexpected fetch: ${url}`);
  };
  const env = {
    POD_BUCKET: bucket,
    GITHUB_DISPATCH_TOKEN: 'ghp_super_secret',
    KODY_API_TOKEN: 'kody_super_secret',
    KODY_PACKAGE_ID: 'pkg-1',
    ALERT_WEBHOOK_URL: 'https://hooks.example.test/alert',
    ALERT_AFTER_UTC: '07:35',
  };

  // 06:20 UTC: before deadline -> skip silently, zero alerts.
  const early = await runDailySchedule(env, { fetcher, sleep: noSleep, now: () => new Date('2026-12-29T06:20:00Z') });
  assert.equal(early.action, 'skipped');
  assert.equal(early.reason, 'no_draft');
  assert.equal(alerts.length, 0);
  assert.equal(dispatchCalls, 0);

  // 07:35 UTC: past deadline -> emit one redacted alert.
  const late = await runDailySchedule(env, { fetcher, sleep: noSleep, now: () => new Date('2026-12-29T07:35:00Z') });
  assert.equal(late.action, 'alerted');
  assert.equal(late.alertSent, 'missing_draft_past_deadline');
  assert.equal(alerts.length, 1);
  const serializedAlert = JSON.stringify(alerts[0]);
  assert.doesNotMatch(serializedAlert, /ghp_super_secret|kody_super_secret/);

  // 07:50 UTC: deduplicated -> does not send a second alert.
  const later = await runDailySchedule(env, { fetcher, sleep: noSleep, now: () => new Date('2026-12-29T07:50:00Z') });
  assert.equal(later.action, 'skipped');
  assert.equal(alerts.length, 1);
});

test('Cloudflare scheduler: degrades gracefully through Kody D1 overload and dispatches GitHub directly', async () => {
  const bucket = fakeR2({ 'episodes.json': { episodes: [], pendingDeletes: [] } });
  let dispatchCalls = 0;
  const fetcher = async (url) => {
    const s = String(url);
    if (s.includes('api.kody.codes')) {
      return jsonResponse({ error: { message: 'D1_ERROR: D1 DB is overloaded.' } }, 503);
    }
    if (s.includes('/runs')) return jsonResponse({ workflow_runs: [] });
    if (s.includes('/dispatches')) {
      dispatchCalls++;
      return new Response(null, { status: 204 });
    }
    throw new Error(`Unexpected fetch: ${url}`);
  };

  const result = await runDailySchedule(
    {
      POD_BUCKET: bucket,
      GITHUB_DISPATCH_TOKEN: 'ghp_secret',
      KODY_API_TOKEN: 'kody_secret',
      KODY_PACKAGE_ID: 'pkg-1',
    },
    { fetcher, sleep: noSleep, now: () => new Date('2026-12-29T06:35:00Z') },
  );

  assert.equal(result.action, 'dispatched');
  assert.equal(result.reason, 'recovery_kody_transient');
  assert.equal(result.kodyStatus, 'error');
  assert.equal(dispatchCalls, 1);
});

test('Cloudflare scheduler: stops after bounded recovery retries on persistent workflow failure and alerts once', async () => {
  const bucket = fakeR2({
    'episodes.json': { episodes: [], pendingDeletes: [] },
    'ops/daily-scheduler-state.json': {
      days: { '2026-12-29': { dispatches: 2, alertsSent: {} } },
    },
  });
  const alerts = [];
  let dispatchCalls = 0;
  const fetcher = async (url, init) => {
    const s = String(url);
    if (s.includes('/runs')) {
      return jsonResponse({
        workflow_runs: [
          {
            id: 777,
            status: 'completed',
            conclusion: 'failure',
            event: 'workflow_dispatch',
            created_at: '2026-12-29T06:35:01Z',
            html_url: 'https://github.com/infoxicator/private-pod/actions/runs/777',
          },
        ],
      });
    }
    if (s.includes('hooks.example.test')) {
      alerts.push(JSON.parse(init.body));
      return new Response('ok', { status: 200 });
    }
    if (s.includes('/dispatches')) dispatchCalls++;
    throw new Error(`Unexpected fetch: ${url}`);
  };

  const env = {
    POD_BUCKET: bucket,
    GITHUB_DISPATCH_TOKEN: 'ghp_secret',
    ALERT_WEBHOOK_URL: 'https://hooks.example.test/alert',
  };

  const res = await runDailySchedule(env, { fetcher, sleep: noSleep, now: () => new Date('2026-12-29T07:20:00Z') });
  assert.equal(res.action, 'alerted');
  assert.equal(res.reason, 'workflow_failed');
  assert.equal(res.alertSent, 'workflow_failed');
  assert.equal(dispatchCalls, 0);
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].runId, 777);
});

test('Cloudflare scheduler: internal ops state file is never exposed by public Worker HTTP route', async () => {
  const token = 'a'.repeat(64);
  const bucket = fakeR2({
    'ops/daily-scheduler-state.json': { days: { '2026-12-29': { dispatches: 1, alertsSent: {} } } },
  });
  const res = await worker.fetch(
    new Request(`https://example.workers.dev/${token}/ops/daily-scheduler-state.json`),
    { POD_BUCKET: bucket, PODCAST_TOKEN: token },
  );
  assert.equal(res.status, 404);
});

// ---------------------------------------------------------------------------
// 4. bin/pod.mjs daily idempotency (delayed cron, R2 reconciliation without TTS)
//    and workflow redaction/concurrency invariants
// ---------------------------------------------------------------------------

test('pod daily: delayed cron skips already-published date in Kody without touching Gemini TTS', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'daily-skip-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const stub = join(dir, 'stub.mjs');
  const rows = {
    briefings: [{ payload_json: JSON.stringify({ bot: 'muse', status: 'ready', headlines: [{ headline: 'H1' }] }), updated_at: '2026-12-29T06:00:00Z' }],
    drafts: [{ author_bot: 'chatgpt-dot', payload_json: JSON.stringify({ title: 'Today Show', segments: [{ role: 'hook', chapter: 'none', script: 'Sophie: Hello.' }] }), updated_at: '2026-12-29T06:19:10Z' }],
    episodes: [{
      date: '2026-12-29',
      slug: '2026-12-29-daily',
      title: 'Today Show',
      main_story: 'Today Show',
      headlines_json: '[]',
      bots_json: '["chatgpt-dot"]',
      host_team: 'bots',
      duration_sec: 339.18,
      published_at: '2026-12-29T06:21:30Z',
    }],
  };
  await writeFile(stub, `const rows = ${JSON.stringify(rows)};
globalThis.fetch = async (url, options) => {
  if (!String(url).startsWith('https://api.kody.codes/')) throw new Error('Unexpected request to ' + new URL(url).host);
  return Response.json({ rows: rows[/FROM (\\w+)/.exec(JSON.parse(options.body).query)[1]] });
};`);
  const env = { ...process.env, KODY_API_TOKEN: 'fixture', GEMINI_API_KEY: 'fixture', POD_STATE_DIR: dir };
  delete env.POD_EDITOR_MODEL;

  // Note: NO --dry-run flag here! Proves delayed cron does not touch R2 or Gemini TTS.
  const result = await run(process.execPath,
    ['--import', pathToFileURL(stub).href, pod, 'daily', '--date', '2026-12-29', '--json'], { env });
  assert.deepEqual(JSON.parse(result.stdout), {
    skipped: true,
    reason: 'already_published',
    date: '2026-12-29',
    slug: '2026-12-29-daily',
  });
});

test('reconcilePublishedDaily: skips TTS and heals Kody when R2 already published after a Kody D1 failure', async () => {
  const recorded = [];
  const bundle = {
    date: '2026-12-29',
    contributingBots: ['chatgpt-dot', 'muse', 'grok-bot'],
    briefings: [],
    recentEpisodes: [], // Kody missed recording due to D1 overload after R2 publish
    draft: {
      authorBot: 'chatgpt-dot',
      title: 'Already Published Episode',
      summary: 'Summary.',
      segments: [{ role: 'hook', chapter: 'none', script: 'Sophie: Hello.' }],
      updatedAt: '2026-12-29T06:19:10Z',
    },
  };

  const out = await reconcilePublishedDaily({
    date: '2026-12-29',
    slug: '2026-12-29-daily',
    bundle,
    kodyExisting: undefined,
    r2Episodes: [{ slug: '2026-12-29-daily', title: 'Already Published Episode', date: '2026-12-29T06:21:30Z', duration: 339.18 }],
    force: false,
    local: false,
    hostTeam: 'bots',
    recordKody: async (entry) => { recorded.push(entry); },
  });

  assert.equal(out.skip, true);
  assert.deepEqual(out.result, {
    skipped: true,
    reason: 'already_published',
    source: 'r2',
    reconciledKody: true,
    date: '2026-12-29',
    slug: '2026-12-29-daily',
  });
  assert.equal(recorded.length, 1);
  assert.equal(recorded[0].slug, '2026-12-29-daily');
  assert.equal(recorded[0].durationSec, 339.18);
});

test('reconcilePublishedDaily & Cloudflare scheduler: newer draft after publish triggers replacement without force', async () => {
  const bundle = {
    date: '2026-12-29',
    contributingBots: ['chatgpt-dot'],
    briefings: [],
    recentEpisodes: [],
    draft: {
      authorBot: 'chatgpt-dot',
      title: 'Revised Episode',
      segments: [{ role: 'hook', chapter: 'none', script: 'Sophie: Updated.' }],
      updatedAt: '2026-12-29T06:45:00Z',
    },
  };

  const cliDecision = await reconcilePublishedDaily({
    date: '2026-12-29',
    slug: '2026-12-29-daily',
    bundle,
    kodyExisting: undefined,
    r2Episodes: [{ slug: '2026-12-29-daily', title: 'Earlier Cut', date: '2026-12-29T06:21:30Z', duration: 330 }],
    force: false,
    local: false,
  });
  assert.equal(cliDecision.skip, false);
  assert.equal(cliDecision.draftIsNewer, true);

  const bucket = fakeR2({
    'episodes.json': {
      episodes: [{ slug: '2026-12-29-daily', title: 'Earlier Cut', date: '2026-12-29T06:21:30Z' }],
      pendingDeletes: [],
    },
  });
  const dispatched = [];
  const fetcher = async (url, init) => {
    const s = String(url);
    if (s.includes('api.kody.codes')) {
      return jsonResponse({ rows: [{ date: '2026-12-29', author_bot: 'chatgpt-dot', updated_at: '2026-12-29T06:45:00Z' }] });
    }
    if (s.includes('/runs')) {
      return jsonResponse({
        workflow_runs: [{ id: 10, status: 'completed', conclusion: 'success', event: 'workflow_dispatch', created_at: '2026-12-29T06:20:00Z' }],
      });
    }
    if (s.includes('/dispatches')) {
      dispatched.push(JSON.parse(init.body));
      return new Response(null, { status: 204 });
    }
    throw new Error(`Unexpected fetch: ${url}`);
  };
  const schedRes = await runDailySchedule(
    { POD_BUCKET: bucket, GITHUB_DISPATCH_TOKEN: 'ghp_secret', KODY_API_TOKEN: 'kody_secret', KODY_PACKAGE_ID: 'pkg-1' },
    { fetcher, sleep: noSleep, now: () => new Date('2026-12-29T06:50:00Z') },
  );
  assert.equal(schedRes.action, 'dispatched');
  assert.equal(schedRes.reason, 'newer_draft');
  assert.equal(dispatched.length, 1);
  assert.equal(dispatched[0].inputs.force, 'false');
});

test('Cloudflare scheduler: safely disabled when GITHUB_DISPATCH_TOKEN is not yet configured', async () => {
  const bucket = fakeR2({ 'episodes.json': { episodes: [], pendingDeletes: [] } });
  let fetches = 0;
  const res = await runDailySchedule(
    { POD_BUCKET: bucket },
    { fetcher: async () => { fetches++; throw new Error('should not fetch'); }, now: () => new Date('2026-12-29T06:20:00Z') },
  );
  assert.equal(res.action, 'disabled');
  assert.equal(res.reason, 'missing_github_token');
  assert.equal(fetches, 0);
});

test('daily-podcast.yml preserves concurrency, no default force, and redacted public logs', async () => {
  const yml = await readFile(workflowFile, 'utf8');
  assert.match(yml, /group:\s*infoxicator-daily-podcast/);
  assert.match(yml, /cancel-in-progress:\s*false/);
  assert.match(yml, /force:[\s\S]*?default:\s*false/);
  assert.match(yml, /2>\/dev\/null/);
  assert.doesNotMatch(yml, /PODCAST_TOKEN.*echo|GEMINI_API_KEY.*echo|KODY_API_TOKEN.*echo/);
});
