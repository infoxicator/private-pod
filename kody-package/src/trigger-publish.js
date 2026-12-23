import { credential } from 'kody:runtime';
import { assertAllowedKeys, assertPlainObject, validateDate } from './schema.js';

const DISPATCH_URL = 'https://api.github.com/repos/infoxicator/private-pod/actions/workflows/daily-podcast.yml/dispatches';
const WORKFLOW_WEB_URL = 'https://github.com/infoxicator/private-pod/actions/workflows/daily-podcast.yml';

/**
 * Trigger the GitHub Actions workflow (`infoxicator/private-pod` / `daily-podcast.yml`) on demand to render and publish
 * today's Infoxicator Daily Show episode immediately.
 * Call this from ChatGPT Dot (or any bot) right after calling `submitDraft` or `submitBriefing`.
 *
 * @param opts - Optional `{ date?: 'YYYY-MM-DD', cast?: 'bots' | 'uk' | 'us', force?: boolean, dryRun?: boolean, editorModel?: string }`. Unknown keys are rejected.
 * @returns `{ ok: true, dispatched: true, date, cast, force, dryRun, workflowUrl }`.
 * @example
 * import triggerPublish from 'kody:@rubencasas/podcast-inbox/trigger-publish'
 * await triggerPublish({ date: '2026-12-23', cast: 'bots', force: true })
 */
export default async function triggerPublish(opts = {}) {
  assertPlainObject(opts, 'opts');
  assertAllowedKeys(opts, ['date', 'cast', 'force', 'dryRun', 'editorModel'], 'opts');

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
  const res = await gh.fetch(DISPATCH_URL, {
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
    date,
    cast,
    force,
    dryRun,
    editorModel,
    workflowUrl: WORKFLOW_WEB_URL,
  };
}
