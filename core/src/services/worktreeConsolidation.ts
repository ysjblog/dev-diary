import { realpathSync } from 'node:fs';
import type { DB } from '../db/index.js';
import { linkedWorktreePaths, mainRepositoryRoot } from './gitWorktree.js';

function canonical(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

/**
 * Remember the repository's registered worktrees and return every worktree path ever
 * recorded for it. A path that is now a project of its own is left out.
 * Pass `registered` when calling inside a transaction that must not wait for the file system.
 */
export function recordWorktreePaths(db: DB, project: { id: number; root_path: string }, now: string, registered = linkedWorktreePaths(project.root_path)): string[] {
  const insert = db.prepare(`INSERT OR IGNORE INTO project_worktrees (path, project_id, first_seen_at) VALUES (?, ?, ?)`);
  for (const path of registered) insert.run(path, project.id, now);
  const rows = db.prepare(
    `SELECT path FROM project_worktrees
     WHERE project_id = ? AND path NOT IN (SELECT root_path FROM projects WHERE linked_worktree = 0)
     ORDER BY path`,
  ).all(project.id) as Array<{ path: string }>;
  return rows.map((row) => row.path);
}

/**
 * Move what was recorded against a worktree project onto its main project. Content that
 * would overwrite the main project's stays on the hidden row; no project row is deleted.
 * Call inside a transaction.
 */
function moveRecords(db: DB, from: number, to: number): void {
  const ids = { from, to };
  db.prepare(`UPDATE sessions SET project_id = @to WHERE project_id = @from`).run(ids);
  db.prepare(`UPDATE comments SET project_id = @to WHERE project_id = @from`).run(ids);
  db.prepare(
    `INSERT INTO token_usage (date, project_id, agent_name, model, token_total, token_input, token_cached, token_output, token_reasoning)
     SELECT date, @to, agent_name, model, token_total, token_input, token_cached, token_output, token_reasoning
     FROM token_usage WHERE project_id = @from
     ON CONFLICT (date, project_id, agent_name, model) DO UPDATE SET
       token_total = token_total + excluded.token_total,
       token_input = token_input + excluded.token_input,
       token_cached = token_cached + excluded.token_cached,
       token_output = token_output + excluded.token_output,
       token_reasoning = token_reasoning + excluded.token_reasoning`,
  ).run(ids);
  db.prepare(`DELETE FROM token_usage WHERE project_id = @from`).run(ids);
  const duplicates = db.prepare(`SELECT source.id AS source_id, target.id AS target_id
    FROM progress_items source JOIN progress_items target
      ON target.project_id = @to AND target.openspec_change_id = source.openspec_change_id AND target.merged_into_id IS NULL
    WHERE source.project_id = @from AND source.merged_into_id IS NULL`).all(ids) as Array<{ source_id: number; target_id: number }>;
  for (const { source_id, target_id } of duplicates) {
    db.prepare(`UPDATE progress_items SET
      user_status = (SELECT user_status FROM progress_items WHERE id = @source),
      user_status_at = (SELECT user_status_at FROM progress_items WHERE id = @source),
      reject_reason = (SELECT reject_reason FROM progress_items WHERE id = @source),
      rejected_at = (SELECT rejected_at FROM progress_items WHERE id = @source),
      changed_after_decision = (SELECT changed_after_decision FROM progress_items WHERE id = @source)
      WHERE id = @target AND user_status IS NULL AND rejected_at IS NULL`).run({ source: source_id, target: target_id });
    db.prepare(`UPDATE progress_item_turns SET item_id = ? WHERE item_id = ?`).run(target_id, source_id);
    db.prepare(`UPDATE progress_item_events SET item_id = ? WHERE item_id = ?`).run(target_id, source_id);
    db.prepare(`UPDATE progress_items SET merged_into_id = ? WHERE merged_into_id = ?`).run(target_id, source_id);
    db.prepare(`UPDATE progress_items SET merged_into_id = ? WHERE id = ?`).run(target_id, source_id);
  }
  db.prepare(`UPDATE progress_items SET project_id = @to WHERE project_id = @from`).run(ids);
  db.prepare(`INSERT INTO progress_commits(project_id, commit_hash, subject, committed_at, turn_id, certainty, files_json, authored_at)
    SELECT @to, commit_hash, subject, committed_at, turn_id, certainty, files_json, authored_at FROM progress_commits WHERE project_id = @from
    ON CONFLICT(project_id, commit_hash) DO UPDATE SET
      files_json = COALESCE(progress_commits.files_json, excluded.files_json),
      authored_at = COALESCE(progress_commits.authored_at, excluded.authored_at),
      turn_id = CASE WHEN progress_commits.certainty = 'certain' AND excluded.certainty = 'certain' AND progress_commits.turn_id IS NOT excluded.turn_id THEN NULL
        WHEN progress_commits.certainty = 'certain' THEN progress_commits.turn_id WHEN excluded.certainty = 'certain' THEN excluded.turn_id ELSE NULL END,
      certainty = CASE WHEN progress_commits.certainty = 'certain' AND excluded.certainty = 'certain' AND progress_commits.turn_id IS NOT excluded.turn_id THEN 'uncertain'
        WHEN progress_commits.certainty = 'certain' OR excluded.certainty = 'certain' THEN 'certain' ELSE 'uncertain' END`).run(ids);
  db.prepare(`DELETE FROM progress_commits WHERE project_id = @from`).run(ids);
  db.prepare(
    `UPDATE project_daily_diaries SET project_id = @to
     WHERE project_id = @from AND date NOT IN (SELECT date FROM project_daily_diaries WHERE project_id = @to)`,
  ).run(ids);
  db.prepare(
    `UPDATE project_summaries SET project_id = @to
     WHERE project_id = @from AND NOT EXISTS (SELECT 1 FROM project_summaries WHERE project_id = @to)`,
  ).run(ids);
  db.prepare(
    `UPDATE projects SET last_activity_at = (
       SELECT MAX(last_activity_at) FROM projects WHERE id IN (@from, @to)
     ) WHERE id = @to`,
  ).run(ids);
}

/** Attribute tracked worktrees to their main projects. Safe to repeat. Call inside a transaction. */
export function consolidateWorktreeProjects(db: DB, now: string): void {
  const rows = db.prepare(`SELECT id, root_path, linked_worktree FROM projects ORDER BY id`).all() as Array<{
    id: number; root_path: string; linked_worktree: number;
  }>;
  const mains = new Map<string, number>();
  for (const row of rows) {
    if (row.linked_worktree) continue;
    mains.set(canonical(row.root_path), row.id);
    recordWorktreePaths(db, row, now);
  }
  const recorded = db.prepare(`SELECT project_id FROM project_worktrees WHERE path IN (?, ?)`);
  const remember = db.prepare(`INSERT OR IGNORE INTO project_worktrees (path, project_id, first_seen_at) VALUES (?, ?, ?)`);
  for (const row of rows) {
    if (!row.linked_worktree) continue;
    const mainRoot = mainRepositoryRoot(row.root_path);
    const target = (mainRoot ? mains.get(canonical(mainRoot)) : undefined)
      ?? (recorded.get(row.root_path, canonical(row.root_path)) as { project_id: number } | undefined)?.project_id;
    if (target === undefined) continue;
    remember.run(row.root_path, target, now);
    moveRecords(db, row.id, target);
  }
}
