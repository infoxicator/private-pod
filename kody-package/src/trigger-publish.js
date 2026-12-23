import { credential } from 'kody:runtime';
import { assertAllowedKeys, assertPlainObject, validateDate } from './schema.js';

const DEFAULT_REPO = 'infoxicator/private-pod';
const REPO_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

/**
 * Trigger the GitHub Actions workflow (`daily-podcast.yml`) on demand to render and publish
 * today's Daily Show episode immediately.
 * Call this from your chief editor bot (e.g. ChatGPT Dot) right after calling `submitDraft` or `submitBriefing`.
 *
 * @param opts - Optional `{ date?: 'YYYY-MM-DD', cast?: 'bots' | 'uk' | 'us', force?: boolean, dryRun?: boolean, editorModel?: string, repo?: 'owner/repo' }`. Unknown keys are rejected.
 * @returns `{ ok: true, dispatched: true, repo, date, cast, force, dryRun, workflowUrl }`.
 * @example
 * import triggerPublish from 'kody:@rubencasas/podcast-inbox/trigger-publish'
 * await triggerPublish({ date: '2026-12-23', cast: 'bots', force: true })
 */
export default async function triggerPublish(opts = {}) {
  assertPlainObject(opts, 'opts');
  assertAllowedKeys(opts, ['date', 'cast', 'force', 'dryRun', 'editorModel', 'repo'], 'opts');

  const repo = typeof opts.repo === 'string' && opts.repo.trim() ? opts.repo.trim() : DEFAULT_REPO;
  if (!REPO_PATTERN.test(repo)) {
    throw new Error('repo must be in "owner/name" format.');
  }
  const dispatchUrl = `https://api.github.com/repos/${repo}/actions/workflows/daily-podcast.yml/dispatches`;
  const workflowWebUrl = `https://github.com/${repo}/actions/workflows/daily-podcast.yml`;

  const date = validateDate(opts.date);
  const cast = opts.cast ?? 'bots';
  if (!['bots', 'uk', 'us'].includes(cast)) {
    throw new Error('cast must be "bots", "uk", or "us".');
  }
  const force = Boolean(opts.force ?? false);
  const dryRun = Boolean(opts.dryRun ?? false);
  const editorModel = typeof opts.editorModel === 'string' && opts.editorModel.trim()
    ? opts.editorModel.trim()
    : 'gemini-4-neon';

  const gh = await credential('github-actions');
  const res = await gh.fetch(dispatchUrl, {
    method: 'POST',
    headers: {
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'Content-Type': 'application/json',
      'User-Agent': 'infoxicator-podcast-inbox',
    },
    body: JSON.stringify({
      ref: 'main',
      inputs: {
        date,
        cast,
        editor_model: editorModel,
        force: String(force),
        dry_run: String(dryRun),
      },
    }),
  });

  if (res.status !== 204 && !res.ok) {
    const detail = (await res.text()).slice(0, 300);
    throw new Error(`GitHub Actions workflow_dispatch failed (HTTP ${res.status}): ${detail}`);
  }

  return {
    ok: true,
    dispatched: true,
    repo,
    date,
    cast,
    force,
    dryRun,
    editorModel,
    workflowUrl: workflowWebUrl,
  };
}
