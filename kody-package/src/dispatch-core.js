import { assertAllowedKeys, assertPlainObject, validateDate } from './schema.js';

export const DEFAULT_REPO = 'infoxicator/private-pod';
export const DEFAULT_WORKFLOW = 'daily-podcast.yml';
export const DEFAULT_REF = 'main';
const REPO_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const ACTIVE_STATUSES = new Set(['queued', 'in_progress', 'waiting', 'requested', 'pending']);
const TRANSIENT_STATUSES = new Set([408, 429, 500, 502, 503, 504]);

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseIsoTimestamp(value, label) {
  if (value == null) return null;
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`${label} must be an ISO 8601 timestamp string.`);
  }
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) {
    throw new Error(`${label} must be a valid ISO 8601 timestamp.`);
  }
  return ms;
}

function isTransientError(error) {
  if (!error) return false;
  if (error.transient === true) return true;
  if (typeof error.status === 'number' && TRANSIENT_STATUSES.has(error.status)) return true;
  const msg = String(error.message ?? error);
  return /D1_ERROR|overloaded|Too many resources|timeout|timed out|ECONNRESET|ETIMEDOUT|fetch failed|network/i.test(msg);
}

function summarizeRun(run) {
  if (!run) return null;
  return {
    id: run.id,
    status: run.status,
    conclusion: run.conclusion ?? null,
    event: run.event ?? null,
    createdAt: run.created_at ?? null,
    updatedAt: run.updated_at ?? null,
    htmlUrl: run.html_url ?? null,
  };
}

function githubHeaders() {
  return {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'Content-Type': 'application/json',
    'User-Agent': 'infoxicator-podcast-inbox',
  };
}

function retryDelayMs(attempt, retryAfterHeader, baseDelayMs) {
  const retryAfterSec = retryAfterHeader ? Number(retryAfterHeader) : NaN;
  if (Number.isFinite(retryAfterSec) && retryAfterSec > 0) {
    return Math.min(retryAfterSec * 1000, 10_000);
  }
  return Math.min(baseDelayMs * (2 ** (attempt - 1)), 10_000);
}

/**
 * List recent runs of daily-podcast.yml on the target branch.
 * Uses only GitHub Actions API (zero Kody D1 dependency).
 */
export async function listWorkflowRuns({
  fetcher,
  repo = DEFAULT_REPO,
  workflow = DEFAULT_WORKFLOW,
  ref = DEFAULT_REF,
  perPage = 10,
}) {
  const url = `https://api.github.com/repos/${repo}/actions/workflows/${encodeURIComponent(workflow)}/runs?branch=${encodeURIComponent(ref)}&per_page=${perPage}`;
  const res = await fetcher(url, {
    method: 'GET',
    headers: githubHeaders(),
  });
  if (!res.ok) {
    const detail = (await res.text()).slice(0, 200);
    const err = new Error(`GitHub Actions run list failed (HTTP ${res.status}): ${detail}`);
    err.status = res.status;
    err.transient = TRANSIENT_STATUSES.has(res.status);
    throw err;
  }
  const body = await res.json();
  return Array.isArray(body?.workflow_runs) ? body.workflow_runs : [];
}

/**
 * Inspect recent GitHub Actions runs to reconcile whether a publish run is
 * already active or already covered a given timestamp/draft window.
 */
export function findMatchingRun(runs, { nowMs, sinceMs = null, recentWindowMs = 10 * 60_000 } = {}) {
  const active = runs.find((run) => ACTIVE_STATUSES.has(run.status));
  if (active) {
    return { kind: 'already_running', run: summarizeRun(active) };
  }

  if (sinceMs !== null) {
    // Allow 5s clock skew between Kody/caller and GitHub's created_at timestamp.
    const floorMs = sinceMs - 5_000;
    const matched = runs.find((run) => {
      const createdMs = Date.parse(run.created_at ?? '');
      if (!Number.isFinite(createdMs) || createdMs < floorMs) return false;
      return run.conclusion === 'success' || ACTIVE_STATUSES.has(run.status);
    });
    if (matched) {
      return { kind: 'reconciled_existing_run', run: summarizeRun(matched) };
    }
  }

  const recentFloorMs = nowMs - recentWindowMs;
  const recentDispatch = runs.find((run) => {
    if (run.event !== 'workflow_dispatch') return false;
    const createdMs = Date.parse(run.created_at ?? '');
    if (!Number.isFinite(createdMs) || createdMs < recentFloorMs) return false;
    return run.conclusion === 'success' || ACTIVE_STATUSES.has(run.status);
  });
  if (recentDispatch) {
    return { kind: 'already_dispatched_recently', run: summarizeRun(recentDispatch) };
  }

  return null;
}

/**
 * Reconciled, idempotent GitHub workflow_dispatch trigger.
 * - Zero D1/packageStorage dependency.
 * - Checks active/reconciled runs before dispatching (when force is false).
 * - Uses bounded retries with exponential backoff on transient GitHub errors,
 *   and re-checks GitHub runs before every retry so uncertain side effects
 *   never cause duplicate dispatches.
 */
export async function dispatchDailyWorkflow(opts = {}, deps = {}) {
  assertPlainObject(opts, 'opts');
  assertAllowedKeys(
    opts,
    ['date', 'cast', 'force', 'dryRun', 'repo', 'draftUpdatedAt', 'reconcileSince'],
    'opts',
  );

  const repo = typeof opts.repo === 'string' && opts.repo.trim() ? opts.repo.trim() : DEFAULT_REPO;
  if (!REPO_PATTERN.test(repo)) {
    throw new Error('repo must be in "owner/name" format.');
  }
  const date = validateDate(opts.date);
  const cast = opts.cast ?? 'bots';
  if (!['bots', 'uk', 'us'].includes(cast)) {
    throw new Error('cast must be "bots", "uk", or "us".');
  }
  const force = Boolean(opts.force ?? false);
  const dryRun = Boolean(opts.dryRun ?? false);
  const draftUpdatedAtMs = parseIsoTimestamp(opts.draftUpdatedAt, 'draftUpdatedAt');
  const reconcileSinceMs = parseIsoTimestamp(opts.reconcileSince, 'reconcileSince');
  const sinceMs = reconcileSinceMs ?? draftUpdatedAtMs;

  const fetcher = deps.fetcher;
  if (typeof fetcher !== 'function') {
    throw new Error('fetcher dependency is required.');
  }
  const sleep = deps.sleep ?? defaultSleep;
  const now = deps.now ?? (() => Date.now());
  const maxAttempts = deps.maxAttempts ?? 3;
  const baseDelayMs = deps.baseDelayMs ?? 500;
  const recentWindowMs = deps.recentWindowMs ?? 10 * 60_000;

  const workflow = deps.workflow ?? DEFAULT_WORKFLOW;
  const ref = deps.ref ?? DEFAULT_REF;
  const dispatchUrl = `https://api.github.com/repos/${repo}/actions/workflows/${encodeURIComponent(workflow)}/dispatches`;
  const workflowWebUrl = `https://github.com/${repo}/actions/workflows/${workflow}`;

  // Step 1: Pre-dispatch reconciliation (skip only when force or dryRun is true).
  if (!force && !dryRun) {
    try {
      const runs = await listWorkflowRuns({ fetcher, repo, workflow, ref });
      const match = findMatchingRun(runs, { nowMs: now(), sinceMs, recentWindowMs });
      if (match) {
        return {
          ok: true,
          dispatched: false,
          status: match.kind,
          repo,
          date,
          cast,
          force,
          dryRun,
          existingRun: match.run,
          workflowUrl: workflowWebUrl,
        };
      }
    } catch (err) {
      // If run inspection fails with a non-transient auth/permission error, surface it;
      // if transient, proceed to bounded dispatch loop which will reconcile on retry.
      if (!isTransientError(err)) throw err;
    }
  }

  // Step 2: Bounded retry/backoff dispatch with pre-retry reconciliation.
  const dispatchStartedMs = now();
  let lastError = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (attempt > 1) {
      // Before retrying an uncertain dispatch failure, check whether the prior
      // attempt actually created a run on GitHub.
      try {
        const runs = await listWorkflowRuns({ fetcher, repo, workflow, ref });
        const matched = findMatchingRun(runs, {
          nowMs: now(),
          sinceMs: dispatchStartedMs,
          recentWindowMs: 0,
        });
        if (matched) {
          return {
            ok: true,
            dispatched: false,
            status: 'reconciled_after_error',
            attempts: attempt - 1,
            repo,
            date,
            cast,
            force,
            dryRun,
            existingRun: matched.run,
            workflowUrl: workflowWebUrl,
          };
        }
      } catch {
        // Reconcile probe failed transiently; continue with bounded retry.
      }
    }

    try {
      const res = await fetcher(dispatchUrl, {
        method: 'POST',
        headers: githubHeaders(),
        body: JSON.stringify({
          ref,
          inputs: {
            date,
            cast,
            force: String(force),
            dry_run: String(dryRun),
          },
        }),
      });

      if (res.status === 204 || res.ok) {
        return {
          ok: true,
          dispatched: true,
          status: 'dispatched',
          attempts: attempt,
          repo,
          date,
          cast,
          force,
          dryRun,
          workflowUrl: workflowWebUrl,
        };
      }

      const detail = (await res.text()).slice(0, 300);
      const err = new Error(`GitHub Actions workflow_dispatch failed (HTTP ${res.status}): ${detail}`);
      err.status = res.status;
      err.transient = TRANSIENT_STATUSES.has(res.status);
      lastError = err;

      if (!err.transient || attempt === maxAttempts) {
        throw err;
      }
      await sleep(retryDelayMs(attempt, res.headers?.get?.('retry-after'), baseDelayMs));
    } catch (err) {
      lastError = err;
      if (!isTransientError(err) || attempt === maxAttempts) {
        throw err;
      }
      await sleep(retryDelayMs(attempt, null, baseDelayMs));
    }
  }

  throw lastError ?? new Error('GitHub Actions workflow_dispatch failed.');
}
