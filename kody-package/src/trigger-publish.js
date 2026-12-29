import { credential } from 'kody:runtime';
import { dispatchDailyWorkflow } from './dispatch-core.js';

/**
 * Trigger the GitHub Actions workflow (`daily-podcast.yml`) on demand to render and publish
 * today's Daily Show episode immediately.
 * Call this from your chief editor bot (e.g. ChatGPT Dot) right after calling `submitDraft`.
 *
 * Uses zero Kody D1 storage calls, reconciles against live GitHub Actions runs before
 * dispatching (so retries after transient Kody D1 errors do not duplicate runs), and uses
 * bounded retries with pre-retry reconciliation on transient GitHub API errors.
 *
 * @param opts - Optional `{ date?: 'YYYY-MM-DD', cast?: 'bots' | 'uk' | 'us', force?: boolean, dryRun?: boolean, repo?: 'owner/repo', draftUpdatedAt?: ISO, reconcileSince?: ISO }`.
 * @returns `{ ok: true, dispatched: boolean, status, repo, date, cast, force, dryRun, existingRun?, workflowUrl }`.
 * @example
 * import triggerPublish from 'kody:@rubencasas/podcast-inbox/trigger-publish'
 * await triggerPublish({ date: '2026-12-29', cast: 'bots', draftUpdatedAt: draft.updatedAt })
 */
export default async function triggerPublish(opts = {}) {
  const gh = await credential('github-actions');
  return dispatchDailyWorkflow(opts, {
    fetcher: (url, init) => gh.fetch(url, init),
  });
}
