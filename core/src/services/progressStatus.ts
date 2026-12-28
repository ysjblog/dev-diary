export type ProgressStatus = 'not_started' | 'in_progress' | 'needs_confirmation' | 'done';
import type { DB } from '../db/index.js';
export type TestRun = { command_hash: string | null; outcome: string; ended_at: string | null; covers?: string[]; covered_by?: string[]; run_branch?: string | null };
/** A passing run of all tests, from any conversation of the project. */
export type FullPass = { covers: string[]; branch: string | null; ended_at: string | null };
export type StatusTurn = { id?: number; finished: boolean | number; started_at?: string; ended_at: string | null; reply_text: string | null; branch: string | null; edit_state: string; code_edited_at: string | null; code_edited_known_at?: string | null; test_runs: TestRun[] };
export type StatusFacts = { turns: StatusTurn[]; commits: { certainty: string; committed_at: string }[]; grouping: string; tree_clean_at?: string | null; file_linked?: boolean; full_passes?: FullPass[]; claims: { turn_id?: number; kind: string; quote: string }[]; tasks: { ticked: number; unticked: number } | null };

function instant(at: string | null | undefined): number {
  return at ? Date.parse(at) : NaN;
}

export function compareTestRuns(a: TestRun, b: TestRun): number {
  const left = instant(a.ended_at), right = instant(b.ended_at);
  return (Number.isFinite(left) ? left : -Infinity) - (Number.isFinite(right) ? right : -Infinity);
}

export function readFullPasses(db: DB, projectId: number): FullPass[] {
  const rows = db.prepare(`SELECT json_extract(r.value,'$.run_branch') AS branch,json_extract(r.value,'$.covers') AS covers,json_extract(r.value,'$.ended_at') AS ended_at
    FROM progress_turns t JOIN sessions s ON s.id=t.session_id, json_each(CASE WHEN json_valid(t.test_runs_json) THEN t.test_runs_json ELSE '[]' END) r
    WHERE s.project_id=? AND json_extract(r.value,'$.run_branch') IS NOT NULL AND t.test_runs_json LIKE '%"covers":["%'
    AND json_extract(r.value,'$.outcome')='passed' AND json_array_length(r.value,'$.covers')>0`).all(projectId) as { branch: string; covers: string; ended_at: string | null }[];
  return rows.map(r => ({ ...r, covers: JSON.parse(r.covers) as string[] }));
}

/** Shown on the card, but too vague to keep committed work from being done. */
const REMINDERS = ['test_result_unclear', 'edit_records_unknown'];

export function calculateProgressStatus(facts: StatusFacts): { status: ProgressStatus; reported: boolean; missing: string[]; file_linked: boolean } {
  const turns = [...facts.turns].sort((a, b) => instant(a.started_at ?? a.ended_at) - instant(b.started_at ?? b.ended_at) || (a.id ?? 0) - (b.id ?? 0));
  const latest = turns.at(-1);
  const claims = facts.claims.filter(c => (c?.turn_id === latest?.id || (latest?.id == null && c?.kind === 'remaining')) && typeof c?.quote === 'string' && c.quote.trim().length > 0 && latest?.reply_text?.includes(c.quote));
  const commits = facts.commits.filter(c => c.certainty === 'certain');
  const runs = turns.flatMap(t => t.test_runs.map(r => ({ ...r, branch: t.branch }))).sort(compareTestRuns);
  // A guessed edit (an unrecognised shell command) leaves no mark when the project's
  // tracked files were seen clean afterwards and a commit linked directly to one of the
  // item's turns exists. Edits made by a file tool are never cleared this way.
  const cleanAt = instant(facts.tree_clean_at);
  const cleared = (t: StatusTurn) => commits.length > 0 && Number.isFinite(cleanAt) && instant(t.code_edited_at) <= cleanAt;
  // Any unrecognised shell change in the turn is a guess, even when a later file-tool
  // edit in the same turn moved both edit times to the same instant.
  const guessed = (t: StatusTurn) => t.edit_state === 'possible' || (!!t.code_edited_at && !(instant(t.code_edited_at) <= instant(t.code_edited_known_at)));
  const edits = turns.map(t => cleared(t) ? (t.code_edited_known_at ?? null) : t.code_edited_at).filter((x): x is string => !!x).sort((a,b) => instant(a)-instant(b));
  const lastEdit = edits.at(-1);
  // A commit linked through files (worked out file by file by the evidence reader)
  // covers every edit made by a file tool; a guess it cannot see still blocks it.
  const fileLinked = !!facts.file_linked && !turns.some(t => guessed(t) && !cleared(t));
  const hasCommit = commits.length > 0 || fileLinked;
  const missing: string[] = [];
  if (!latest?.finished) missing.push('turn_unfinished');
  if (!hasCommit) missing.push('no_certain_commit');
  // Scan newest first. A pass only covers strictly earlier attempts on
  // the same known branch with the same relative directory and command, or
  // attempts that a full test run includes.
  const passes = new Map<string, number>();
  const fullPasses = [...(facts.full_passes ?? []), ...runs.filter(r => r.outcome === 'passed').map(r => ({ covers: r.covers ?? [], branch: r.run_branch ?? null, ended_at: r.ended_at }))];
  // The branch is the one of the run itself: a turn may switch branches halfway.
  const coveredLater = (run: TestRun) => !!run.run_branch && run.run_branch !== 'HEAD' && !!run.covered_by?.length &&
    fullPasses.some(p => p.branch === run.run_branch && instant(p.ended_at) > instant(run.ended_at) && p.covers.some(c => run.covered_by!.includes(c)));
  let failed = false, unclear = false;
  for (const run of runs.reverse()) {
    const at = instant(run.ended_at);
    const key = run.command_hash && run.branch && Number.isFinite(at)
      ? JSON.stringify([run.branch, run.command_hash]) : null;
    if (run.outcome === 'passed') {
      if (key && !passes.has(key)) passes.set(key, at);
    } else if ((!key || !(Number(passes.get(key)) > at)) && !coveredLater(run)) {
      if (run.outcome === 'inconclusive') unclear = true;
      else failed = true;
    }
  }
  if (failed) missing.push('failed_test_not_rerun');
  if (unclear) missing.push('test_result_unclear');
  if (turns.some(t => t.edit_state === 'unknown' || (t.edit_state === 'possible' && !t.code_edited_at))) missing.push('edit_records_unknown');
  if (lastEdit && !fileLinked && !commits.some(c => instant(c.committed_at) >= instant(lastEdit))) missing.push('code_changed_after_commit');
  if (facts.grouping === 'provisional') missing.push('not_yet_grouped');
  if (facts.tasks && facts.tasks.unticked > 0) missing.push('openspec_tasks_unticked');
  if (claims.some(c => c.kind === 'remaining' || c.kind === 'not_started') ||
      facts.claims.some(c => c?.kind === 'remaining' && latest?.id != null && c.turn_id == null)) missing.push('work_remains');
  const reported = latest?.id != null && facts.grouping === 'provider' && !!latest.finished &&
    claims.some(c => c.kind === 'finished') &&
    !missing.some(code => ['failed_test_not_rerun', 'openspec_tasks_unticked', 'work_remains'].includes(code));
  const file_linked = fileLinked;
  if (missing.every(code => REMINDERS.includes(code))) return { status: 'done', reported: false, missing, file_linked };
  if (latest?.finished && (hasCommit || claims.some(c => c.kind === 'finished'))) return { status: 'needs_confirmation', reported, missing, file_linked };
  if (!facts.commits.length && !fileLinked && !edits.length && !runs.length && ((facts.tasks && !facts.tasks.ticked) || claims.some(c => c.kind === 'not_started'))) return { status: 'not_started', reported: false, missing, file_linked };
  return { status: 'in_progress', reported: false, missing, file_linked };
}

export function displayedProgressStatus(item: { user_status: string | null; auto_status: string; rejected_at: string | null; latest_finished_at: string | null; user_status_at?: string | null }): string {
  if (item.rejected_at && item.latest_finished_at && item.latest_finished_at > item.rejected_at && (!item.user_status_at || item.user_status_at <= item.rejected_at)) return item.auto_status === 'done' ? 'needs_confirmation' : item.auto_status;
  return item.user_status ?? item.auto_status;
}
