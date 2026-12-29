export interface SchedulerEnv {
  POD_BUCKET: R2Bucket;
  GITHUB_DISPATCH_TOKEN?: string;
  GITHUB_REPO?: string;
  GITHUB_WORKFLOW?: string;
  GITHUB_REF?: string;
  KODY_API_TOKEN?: string;
  KODY_PACKAGE_ID?: string;
  ALERT_WEBHOOK_URL?: string;
  ALERT_AFTER_UTC?: string;
  DAILY_CAST?: string;
}

export interface WorkflowRun {
  id: number;
  status: string;
  conclusion: string | null;
  event?: string;
  created_at: string;
  updated_at?: string;
  html_url?: string;
}

export interface SchedulerDeps {
  fetcher?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => Date;
  maxAttempts?: number;
  baseDelayMs?: number;
  recentCooldownMs?: number;
  maxRecoveryDispatches?: number;
  maxDailyDispatches?: number;
}

export interface DaySchedulerState {
  dispatches: number;
  lastDispatchAt?: string;
  lastAction?: string;
  lastRunId?: number;
  lastRunConclusion?: string | null;
  alertsSent: Record<string, string>;
}

export interface SchedulerStateDoc {
  days: Record<string, DaySchedulerState>;
}

export interface ScheduleResult {
  action: 'disabled' | 'skipped' | 'dispatched' | 'reconciled' | 'alerted' | 'failed';
  reason: string;
  date: string;
  slug: string;
  runId?: number;
  attempts?: number;
  alertSent?: string;
  kodyStatus?: 'found' | 'missing' | 'error' | 'unconfigured';
}

const STATE_KEY = 'ops/daily-scheduler-state.json';
const EPISODES_KEY = 'episodes.json';
const KODY_API = 'https://api.kody.codes';
const DEFAULT_REPO = 'infoxicator/private-pod';
const DEFAULT_WORKFLOW = 'daily-podcast.yml';
const DEFAULT_REF = 'main';
const DEFAULT_ALERT_AFTER_UTC = '07:35';
const ACTIVE_STATUSES = new Set(['queued', 'in_progress', 'waiting', 'requested', 'pending']);
const FAILED_CONCLUSIONS = new Set(['failure', 'timed_out', 'startup_failure', 'cancelled']);
const TRANSIENT_STATUSES = new Set([408, 429, 500, 502, 503, 504]);
const TRANSIENT_MESSAGE = /D1_ERROR|overloaded|Too many resources|SQLITE_BUSY|database is locked|timeout|timed out|ECONNRESET|ETIMEDOUT|fetch failed/i;

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function todayLondonDate(now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/London',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const byType = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  return `${byType.year}-${byType.month}-${byType.day}`;
}

export function isPastUtcTime(now: Date, hhmm: string = DEFAULT_ALERT_AFTER_UTC): boolean {
  const match = /^(\d{2}):(\d{2})$/.exec(hhmm.trim());
  const targetH = match ? Number(match[1]) : 7;
  const targetM = match ? Number(match[2]) : 35;
  const currentMinutes = now.getUTCHours() * 60 + now.getUTCMinutes();
  return currentMinutes >= targetH * 60 + targetM;
}

function isTransientError(error: unknown): boolean {
  if (!error) return false;
  const err = error as { transient?: boolean; status?: number; message?: string };
  if (err.transient === true) return true;
  if (typeof err.status === 'number' && TRANSIENT_STATUSES.has(err.status)) return true;
  return TRANSIENT_MESSAGE.test(String(err.message ?? error));
}

function githubHeaders(token: string): Record<string, string> {
  return {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'Content-Type': 'application/json',
    'User-Agent': 'infoxicator-daily-scheduler',
  };
}

function retryDelayMs(attempt: number, retryAfterHeader: string | null | undefined, baseDelayMs: number): number {
  const retryAfterSec = retryAfterHeader ? Number(retryAfterHeader) : NaN;
  if (Number.isFinite(retryAfterSec) && retryAfterSec > 0) {
    return Math.min(retryAfterSec * 1000, 10_000);
  }
  return Math.min(baseDelayMs * (2 ** (attempt - 1)), 10_000);
}

async function readPublishedEpisode(bucket: R2Bucket, slug: string): Promise<{ slug: string; date: string } | null> {
  const obj = await bucket.get(EPISODES_KEY);
  if (!obj) return null;
  try {
    const data = JSON.parse(await obj.text()) as { episodes?: Array<{ slug?: string; date?: string }> };
    const found = (data.episodes ?? []).find((ep) => ep?.slug === slug && typeof ep.date === 'string');
    return found ? { slug: found.slug!, date: found.date! } : null;
  } catch {
    return null;
  }
}

async function readState(bucket: R2Bucket): Promise<SchedulerStateDoc> {
  const obj = await bucket.get(STATE_KEY);
  if (!obj) return { days: {} };
  try {
    const parsed = JSON.parse(await obj.text()) as Partial<SchedulerStateDoc>;
    if (parsed && parsed.days && typeof parsed.days === 'object') {
      return { days: parsed.days };
    }
  } catch {
    // Recover from corrupt state file cleanly.
  }
  return { days: {} };
}

async function writeState(bucket: R2Bucket, doc: SchedulerStateDoc, keepDays = 14): Promise<void> {
  const keys = Object.keys(doc.days).sort().slice(-keepDays);
  const pruned: SchedulerStateDoc = {
    days: Object.fromEntries(keys.map((k) => [k, doc.days[k]])),
  };
  await bucket.put(STATE_KEY, JSON.stringify(pruned, null, 2) + '\n', {
    httpMetadata: { contentType: 'application/json; charset=utf-8' },
  });
}

type KodyDraftCheck =
  | { status: 'unconfigured' }
  | { status: 'missing' }
  | { status: 'found'; updatedAt: string }
  | { status: 'error'; transient: boolean };

async function checkKodyDraft(
  env: SchedulerEnv,
  date: string,
  fetcher: typeof fetch,
  sleep: (ms: number) => Promise<void>,
  maxAttempts: number,
  baseDelayMs: number,
): Promise<KodyDraftCheck> {
  if (!env.KODY_API_TOKEN || !env.KODY_PACKAGE_ID) {
    return { status: 'unconfigured' };
  }
  const storageId = `package:${env.KODY_PACKAGE_ID}`;
  const url = `${KODY_API}/v1/storage/${encodeURIComponent(storageId)}/query`;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const res = await fetcher(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${env.KODY_API_TOKEN}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          query: 'SELECT date, author_bot, updated_at FROM drafts WHERE date = ? LIMIT 1',
          params: [date],
          writable: false,
        }),
      });
      const text = await res.text();
      let body: { rows?: Array<{ updated_at?: string }>; result?: { rows?: Array<{ updated_at?: string }> }; error?: { message?: string } } | null = null;
      try {
        body = text ? JSON.parse(text) : null;
      } catch {
        body = null;
      }
      if (!res.ok) {
        const message = body?.error?.message ?? `HTTP ${res.status}`;
        const err = Object.assign(new Error(message), {
          status: res.status,
          transient: TRANSIENT_STATUSES.has(res.status) || TRANSIENT_MESSAGE.test(message),
        });
        throw err;
      }
      if (body?.error?.message) {
        const err = Object.assign(new Error(body.error.message), {
          transient: TRANSIENT_MESSAGE.test(body.error.message),
        });
        throw err;
      }
      const rows = body?.rows ?? body?.result?.rows ?? [];
      const row = rows[0];
      if (!row?.updated_at) return { status: 'missing' };
      return { status: 'found', updatedAt: row.updated_at };
    } catch (error) {
      const transient = isTransientError(error);
      if (!transient || attempt === maxAttempts) {
        return { status: 'error', transient };
      }
      await sleep(retryDelayMs(attempt, null, baseDelayMs));
    }
  }
  return { status: 'error', transient: true };
}

async function listWorkflowRuns(
  env: SchedulerEnv,
  token: string,
  fetcher: typeof fetch,
): Promise<WorkflowRun[]> {
  const repo = env.GITHUB_REPO || DEFAULT_REPO;
  const workflow = env.GITHUB_WORKFLOW || DEFAULT_WORKFLOW;
  const ref = env.GITHUB_REF || DEFAULT_REF;
  const url = `https://api.github.com/repos/${repo}/actions/workflows/${encodeURIComponent(workflow)}/runs?branch=${encodeURIComponent(ref)}&per_page=10`;
  const res = await fetcher(url, {
    method: 'GET',
    headers: githubHeaders(token),
  });
  if (!res.ok) {
    throw Object.assign(new Error(`GitHub run list HTTP ${res.status}`), {
      status: res.status,
      transient: TRANSIENT_STATUSES.has(res.status),
    });
  }
  const body = (await res.json()) as { workflow_runs?: WorkflowRun[] };
  return Array.isArray(body?.workflow_runs) ? body.workflow_runs : [];
}

async function sendAlertOnce(
  env: SchedulerEnv,
  dayState: DaySchedulerState,
  code: string,
  payload: Record<string, unknown>,
  now: Date,
  fetcher: typeof fetch,
): Promise<boolean> {
  if (dayState.alertsSent[code]) return false;
  dayState.alertsSent[code] = now.toISOString();
  if (!env.ALERT_WEBHOOK_URL) return true;
  try {
    await fetcher(env.ALERT_WEBHOOK_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': 'infoxicator-daily-scheduler' },
      body: JSON.stringify({
        service: 'infoxicator-daily-scheduler',
        severity: 'error',
        code,
        timestamp: now.toISOString(),
        ...payload,
      }),
    });
  } catch {
    // Operational alert delivery is best-effort; never crash the scheduler.
  }
  return true;
}

export async function runDailySchedule(
  env: SchedulerEnv,
  deps: SchedulerDeps = {},
): Promise<ScheduleResult> {
  const fetcher = deps.fetcher ?? fetch;
  const sleep = deps.sleep ?? defaultSleep;
  const now = deps.now ? deps.now() : new Date();
  const nowMs = now.getTime();
  const maxAttempts = deps.maxAttempts ?? 3;
  const baseDelayMs = deps.baseDelayMs ?? 500;
  const recentCooldownMs = deps.recentCooldownMs ?? 10 * 60_000;
  const maxRecoveryDispatches = deps.maxRecoveryDispatches ?? 2;
  const maxDailyDispatches = deps.maxDailyDispatches ?? 4;

  const date = todayLondonDate(now);
  const slug = `${date}-daily`;

  if (!env.GITHUB_DISPATCH_TOKEN) {
    return { action: 'disabled', reason: 'missing_github_token', date, slug };
  }
  const token = env.GITHUB_DISPATCH_TOKEN;
  const repo = env.GITHUB_REPO || DEFAULT_REPO;
  const workflow = env.GITHUB_WORKFLOW || DEFAULT_WORKFLOW;
  const ref = env.GITHUB_REF || DEFAULT_REF;
  const cast = env.DAILY_CAST || 'bots';
  const alertAfterUtc = env.ALERT_AFTER_UTC || DEFAULT_ALERT_AFTER_UTC;

  const stateDoc = await readState(env.POD_BUCKET);
  const dayState: DaySchedulerState = stateDoc.days[date] ?? { dispatches: 0, alertsSent: {} };
  stateDoc.days[date] = dayState;

  const persist = async (result: ScheduleResult): Promise<ScheduleResult> => {
    dayState.lastAction = `${result.action}:${result.reason}`;
    if (result.runId !== undefined) dayState.lastRunId = result.runId;
    await writeState(env.POD_BUCKET, stateDoc);
    return result;
  };

  // Step 1: Authoritative R2 check (zero external calls if already published).
  const published = await readPublishedEpisode(env.POD_BUCKET, slug);

  // Step 2: Optional Kody draft check (metadata only, bounded retry on D1 transient).
  const kody = await checkKodyDraft(env, date, fetcher, sleep, maxAttempts, baseDelayMs);

  // Step 3: Skip immediately if R2 already has today's episode and no newer draft exists.
  const draftIsNewer = Boolean(
    published &&
      kody.status === 'found' &&
      Date.parse(kody.updatedAt) > Date.parse(published.date),
  );
  if (published && !draftIsNewer) {
    return persist({
      action: 'skipped',
      reason: 'already_published',
      date,
      slug,
      kodyStatus: kody.status,
    });
  }

  // Step 4: If Kody explicitly reports no draft yet, do not dispatch wasted Actions runs.
  if (kody.status === 'missing') {
    let alertSent: string | undefined;
    if (isPastUtcTime(now, alertAfterUtc)) {
      const sent = await sendAlertOnce(
        env,
        dayState,
        'missing_draft_past_deadline',
        { date, slug, detail: 'No editor draft found in Kody past morning deadline.' },
        now,
        fetcher,
      );
      if (sent) alertSent = 'missing_draft_past_deadline';
    }
    return persist({
      action: alertSent ? 'alerted' : 'skipped',
      reason: 'no_draft',
      date,
      slug,
      alertSent,
      kodyStatus: kody.status,
    });
  }

  // Step 5: Reconcile with actual GitHub Actions runs before dispatching.
  let runs: WorkflowRun[] = [];
  try {
    runs = await listWorkflowRuns(env, token, fetcher);
  } catch (error) {
    const alertSent = isPastUtcTime(now, alertAfterUtc)
      ? (await sendAlertOnce(
          env,
          dayState,
          'github_api_unreachable',
          { date, slug, detail: 'Could not query GitHub Actions workflow runs.' },
          now,
          fetcher,
        )
          ? 'github_api_unreachable'
          : undefined)
      : undefined;
    if (!isTransientError(error)) {
      return persist({
        action: 'failed',
        reason: 'github_runs_error',
        date,
        slug,
        alertSent,
        kodyStatus: kody.status,
      });
    }
    // Transient run-list error: fall through to bounded dispatch loop which reconciles before retrying.
  }

  const activeRun = runs.find((run) => ACTIVE_STATUSES.has(run.status));
  if (activeRun) {
    return persist({
      action: 'skipped',
      reason: 'already_running',
      date,
      slug,
      runId: activeRun.id,
      kodyStatus: kody.status,
    });
  }

  const recentFloorMs = nowMs - recentCooldownMs;
  const recentNonFailedRun = runs.find((run) => {
    const createdMs = Date.parse(run.created_at ?? '');
    if (!Number.isFinite(createdMs) || createdMs < recentFloorMs) return false;
    return !FAILED_CONCLUSIONS.has(run.conclusion ?? '');
  });
  if (recentNonFailedRun) {
    // If a draft is known to be newer than that recent run, allow dispatch; otherwise respect cooldown.
    const recentCreatedMs = Date.parse(recentNonFailedRun.created_at);
    const newerDraftAfterRecentRun =
      kody.status === 'found' && Date.parse(kody.updatedAt) > recentCreatedMs + 5_000;
    if (!newerDraftAfterRecentRun) {
      return persist({
        action: 'skipped',
        reason: 'recent_run_cooldown',
        date,
        slug,
        runId: recentNonFailedRun.id,
        kodyStatus: kody.status,
      });
    }
  }

  // Check if the latest run for today failed and whether recovery retries are exhausted.
  const todayFloorMs = Date.parse(`${date}T00:00:00Z`);
  const todayRuns = runs.filter((run) => {
    const createdMs = Date.parse(run.created_at ?? '');
    return Number.isFinite(createdMs) && createdMs >= todayFloorMs;
  });
  const latestTodayRun = todayRuns[0];
  if (latestTodayRun) {
    dayState.lastRunId = latestTodayRun.id;
    dayState.lastRunConclusion = latestTodayRun.conclusion;
  }

  if (latestTodayRun && FAILED_CONCLUSIONS.has(latestTodayRun.conclusion ?? '')) {
    if (dayState.dispatches >= maxRecoveryDispatches) {
      const sent = await sendAlertOnce(
        env,
        dayState,
        'workflow_failed',
        {
          date,
          slug,
          runId: latestTodayRun.id,
          runUrl: latestTodayRun.html_url,
          conclusion: latestTodayRun.conclusion,
          dispatches: dayState.dispatches,
          detail: 'Daily podcast workflow failed and recovery retries are exhausted.',
        },
        now,
        fetcher,
      );
      return persist({
        action: 'alerted',
        reason: 'workflow_failed',
        date,
        slug,
        runId: latestTodayRun.id,
        alertSent: sent ? 'workflow_failed' : undefined,
        kodyStatus: kody.status,
      });
    }
  }

  if (dayState.dispatches >= maxDailyDispatches) {
    const sent = await sendAlertOnce(
      env,
      dayState,
      'max_dispatches_reached',
      {
        date,
        slug,
        dispatches: dayState.dispatches,
        detail: 'Reached daily dispatch cap without episode appearing in R2.',
      },
      now,
      fetcher,
    );
    return persist({
      action: 'alerted',
      reason: 'max_dispatches_reached',
      date,
      slug,
      alertSent: sent ? 'max_dispatches_reached' : undefined,
      kodyStatus: kody.status,
    });
  }

  // Step 6: Direct GitHub workflow_dispatch with bounded retry/backoff and pre-retry reconciliation.
  const dispatchUrl = `https://api.github.com/repos/${repo}/actions/workflows/${encodeURIComponent(workflow)}/dispatches`;
  const dispatchStartedMs = nowMs;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (attempt > 1) {
      try {
        const refreshedRuns = await listWorkflowRuns(env, token, fetcher);
        const reconciled = refreshedRuns.find((run) => {
          if (ACTIVE_STATUSES.has(run.status)) return true;
          const createdMs = Date.parse(run.created_at ?? '');
          return (
            run.event === 'workflow_dispatch' &&
            Number.isFinite(createdMs) &&
            createdMs >= dispatchStartedMs - 5_000
          );
        });
        if (reconciled) {
          dayState.dispatches += 1;
          dayState.lastDispatchAt = now.toISOString();
          return persist({
            action: 'reconciled',
            reason: 'reconciled_after_error',
            date,
            slug,
            runId: reconciled.id,
            attempts: attempt - 1,
            kodyStatus: kody.status,
          });
        }
      } catch {
        // Reconcile probe failed transiently; continue bounded retry.
      }
    }

    try {
      const res = await fetcher(dispatchUrl, {
        method: 'POST',
        headers: githubHeaders(token),
        body: JSON.stringify({
          ref,
          inputs: {
            date,
            cast,
            force: 'false',
            dry_run: 'false',
          },
        }),
      });
      if (res.status === 204 || res.ok) {
        dayState.dispatches += 1;
        dayState.lastDispatchAt = now.toISOString();
        return persist({
          action: 'dispatched',
          reason: draftIsNewer ? 'newer_draft' : kody.status === 'error' ? 'recovery_kody_transient' : 'scheduled_publish',
          date,
          slug,
          attempts: attempt,
          kodyStatus: kody.status,
        });
      }

      const transient = TRANSIENT_STATUSES.has(res.status);
      if (!transient || attempt === maxAttempts) {
        const sent = await sendAlertOnce(
          env,
          dayState,
          'dispatch_failed',
          {
            date,
            slug,
            httpStatus: res.status,
            attempts: attempt,
            detail: 'GitHub workflow_dispatch failed.',
          },
          now,
          fetcher,
        );
        return persist({
          action: 'failed',
          reason: `dispatch_http_${res.status}`,
          date,
          slug,
          attempts: attempt,
          alertSent: sent ? 'dispatch_failed' : undefined,
          kodyStatus: kody.status,
        });
      }
      await sleep(retryDelayMs(attempt, res.headers?.get?.('retry-after'), baseDelayMs));
    } catch (error) {
      if (!isTransientError(error) || attempt === maxAttempts) {
        const sent = await sendAlertOnce(
          env,
          dayState,
          'dispatch_failed',
          {
            date,
            slug,
            attempts: attempt,
            detail: 'GitHub workflow_dispatch threw an error after bounded retries.',
          },
          now,
          fetcher,
        );
        return persist({
          action: 'failed',
          reason: 'dispatch_network_error',
          date,
          slug,
          attempts: attempt,
          alertSent: sent ? 'dispatch_failed' : undefined,
          kodyStatus: kody.status,
        });
      }
      await sleep(retryDelayMs(attempt, null, baseDelayMs));
    }
  }

  return persist({
    action: 'failed',
    reason: 'dispatch_exhausted',
    date,
    slug,
    attempts: maxAttempts,
    kodyStatus: kody.status,
  });
}
