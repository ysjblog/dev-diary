import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants, lstatSync, openSync, readSync, fstatSync, closeSync, readdirSync, existsSync } from 'node:fs';
import { join, resolve, parse } from 'node:path';
import type { DB } from '../db/index.js';
import { maskConversationText } from './maskConversationText.mjs';
import { fileLinkedCommits, gitFileLog, type FileCommit } from './progressFileLink.js';
import { calculateProgressStatus, readFullPasses, displayedProgressStatus, type StatusTurn } from './progressStatus.js';

export const PROGRESS_WINDOW_DAYS = 90;
const WINDOW = PROGRESS_WINDOW_DAYS * 86400_000;
const parseArray = (value: string): any[] => { const result: unknown = JSON.parse(value); if (!Array.isArray(result)) throw new Error('invalid_evidence'); return result; };
type Item = { id: number; grouping: string; claims_json: string; openspec_change_id: string | null; auto_status: string; user_status: string | null; user_status_at: string | null; rejected_at: string | null; changed_after_decision: number; waiting_since: string | null; merged_into_id: number | null };
type Turn = { is_work: number; id: number; session_id: number; source_log_ref: string; turn_key: string; origin_key: string; finished: number; ended_at: string | null; started_at: string; reply_text: string | null; branch: string | null; edit_state: string; code_edited_at: string | null; edited_files_json: string | null; test_runs_json: string; commit_attempts_json: string };
type Commit = { hash: string; subject: string; committed_at: string; turn_id: number | null; certainty: 'certain' | 'uncertain' };

const safeChangeId = (id: string) => /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(id) && id !== '.' && id !== '..';

export function listActiveChanges(root: string): { changes: string[]; warning: string | null } {
  try {
    const target = resolve(root, 'openspec', 'changes');
    let path = parse(target).root;
    for (const part of target.slice(path.length).split('/').filter(Boolean)) {
      path = join(path, part);
      if (lstatSync(path).isSymbolicLink()) throw new Error('changes_unreadable');
    }
    const names = readdirSync(target).sort();
    const changes: string[] = [];
    for (const name of names) {
      if (name === 'archive' || !safeChangeId(name)) continue;
      const dir = join(target, name); const stat = lstatSync(dir);
      if (stat.isSymbolicLink() || !stat.isDirectory()) continue;
      let found = false;
      for (const file of ['proposal.md', 'tasks.md']) {
        try { const entry = lstatSync(join(dir, file)); if (!entry.isSymbolicLink() && entry.isFile()) found = true; }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
      }
      if (found) changes.push(name);
      if (changes.length === 100) break;
    }
    return { changes, warning: null };
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? { changes: [], warning: null } : { changes: [], warning: 'changes_unreadable' };
  }
}
function tasks(root: string, id: string): { ticked: number; unticked: number } | null {
  if (!safeChangeId(id)) throw new Error('tasks_unreadable');
  const parts = ['openspec', 'changes', id, 'tasks.md']; let path = root;
  try {
    for (const part of parts) { path = join(path, part); if (lstatSync(path).isSymbolicLink()) throw new Error('tasks_unreadable'); }
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const stat = fstatSync(fd); if (!stat.isFile() || stat.size > 1024 * 1024) throw new Error('tasks_unreadable');
      const buffer = Buffer.alloc(1024 * 1024 + 1); const length = readSync(fd, buffer, 0, buffer.length, 0);
      if (length > 1024 * 1024) throw new Error('tasks_unreadable');
      const text = buffer.subarray(0, length).toString('utf8'); const boxes = [...text.matchAll(/^\s*[-*+]\s+\[([ xX])\]/gm)];
      return { ticked: boxes.filter(x => x[1]!.toLowerCase() === 'x').length, unticked: boxes.filter(x => x[1] === ' ').length };
    } finally { closeSync(fd); }
  } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
}
/** Read task counts for an item and its merged descendants without modifying storage. */
export function readItemTaskCounts(db: DB, projectId: number, itemId: number, cache = new Map<string, { ticked: number; unticked: number } | null>()): { hasChanges: boolean; counts: { ticked: number; unticked: number } | null; unreadable: boolean } {
  const project = db.prepare('SELECT root_path FROM projects WHERE id=?').get(projectId) as { root_path: string } | undefined;
  const changes = db.prepare('WITH RECURSIVE related(id,openspec_change_id) AS (SELECT id,openspec_change_id FROM progress_items WHERE id=? AND project_id=? UNION SELECT p.id,p.openspec_change_id FROM progress_items p JOIN related r ON p.merged_into_id=r.id WHERE p.project_id=?) SELECT DISTINCT openspec_change_id FROM related WHERE openspec_change_id IS NOT NULL').all(itemId, projectId, projectId) as { openspec_change_id: string }[];
  let unreadable = false; let counts: { ticked: number; unticked: number } | null = null;
  for (const { openspec_change_id: id } of changes) {
    if (!cache.has(id)) { try { cache.set(id, project ? tasks(project.root_path, id) : null); } catch { cache.set(id, null); } }
    const value = cache.get(id);
    if (!value) { unreadable = true; continue; }
    counts ??= { ticked: 0, unticked: 0 }; counts.ticked += value.ticked; counts.unticked += value.unticked;
  }
  return { hasChanges: changes.length > 0, counts, unreadable };
}
// True only when git reports no change to any tracked file. Untracked files are ignored on
// purpose: scratch files are not code that still needs a commit. Unreadable means not clean.
function gitTreeClean(root: string): Promise<boolean> {
  return new Promise(resolve => {
    execFile('git', ['--no-pager', '-c', 'core.hooksPath=/dev/null', 'status', '--porcelain', '--untracked-files=no', '--no-renames'], { cwd: root, timeout: 10000, maxBuffer: 4 * 1024 * 1024, encoding: 'utf8', env: { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_'))), GIT_OPTIONAL_LOCKS: '0', GIT_PAGER: 'cat', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' } }, (error, stdout) => resolve(!error && stdout.trim() === ''));
  });
}
function gitLog(root: string, since: string, until: string): Promise<{ hash: string; subject: string; committed_at: string }[]> {
  return new Promise((resolve, reject) => {
    execFile('git', ['--no-pager', '-c', 'core.hooksPath=/dev/null', '-c', 'log.showSignature=false', 'log', '--all', '--no-ext-diff', '--no-textconv', '--no-show-signature', `--since-as-filter=${since}`, `--until=${until}`, '--format=%H%x00%cI%x00%s%x00'], { cwd: root, timeout: 10000, maxBuffer: 4 * 1024 * 1024, encoding: 'utf8', env: { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_'))), GIT_OPTIONAL_LOCKS: '0', GIT_PAGER: 'cat', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' } }, (error, stdout) => {
      if (error) { reject(error); return; }
      try {
        const fields = stdout.split('\0'); if (fields.pop()?.trim()) throw new Error();
        if (fields.length % 3) throw new Error();
        const result = [];
        for (let i = 0; i < fields.length; i += 3) {
          const hash = fields[i]!.trim(); const time = Date.parse(fields[i + 1]!); const masked = maskConversationText(fields[i + 2]!);
          if (!/^[a-f0-9]{40,64}$/.test(hash) || !Number.isFinite(time) || !masked.ok) throw new Error();
          result.push({ hash, committed_at: new Date(time).toISOString(), subject: masked.value });
        }
        resolve(result);
      } catch { reject(new Error('git_unreadable')); }
    });
  });
}

export async function refreshProgressEvidence(db: DB, projectId: number, now = new Date(), guard?: () => void): Promise<string[]> {
  if (db.inTransaction) return ['evidence_transaction_open'];
  const project = db.prepare('SELECT root_path FROM projects WHERE id=?').get(projectId) as { root_path: string } | undefined;
  if (!project) return ['git_unreadable'];
  const since = new Date(now.getTime() - WINDOW).toISOString(), until = now.toISOString();
  let log: Awaited<ReturnType<typeof gitLog>>;
  try { log = await gitLog(project.root_path, since, until); } catch {
    // Without a readable log the old clean observation must not outlive this refresh.
    db.prepare('UPDATE projects SET progress_tree_clean_at=NULL WHERE id=?').run(projectId);
    return ['git_unreadable'];
  }
  // Only linking through files depends on this query; a failure keeps stored file lists.
  let fileLog: Map<string, FileCommit> | null = null;
  try { fileLog = await gitFileLog(project.root_path, since, until); } catch { fileLog = null; }
  // Clean means the main checkout and every linked worktree that still exists are clean.
  const worktrees = (db.prepare('SELECT path FROM project_worktrees WHERE project_id=?').all(projectId) as { path: string }[]).map(row => row.path).filter(path => existsSync(path));
  const treeCleanAt = (await Promise.all([project.root_path, ...worktrees].map(gitTreeClean))).every(Boolean) ? until : null;
  const snapshot = db.prepare('SELECT id,openspec_change_id FROM progress_items WHERE project_id=?').all(projectId) as Pick<Item, 'id' | 'openspec_change_id'>[];
  const counts = new Map<number, { change: string; value: { ticked: number; unticked: number } | null; unreadable: boolean }>();
  for (const item of snapshot) if (item.openspec_change_id) {
    try { counts.set(item.id, { change: item.openspec_change_id, value: tasks(project.root_path, item.openspec_change_id), unreadable: false }); }
    catch { counts.set(item.id, { change: item.openspec_change_id, value: null, unreadable: true }); }
  }
  let warning = false;
  const transaction = db.transaction(() => {
    try { guard?.(); } catch { throw new Error('lease_lost'); }
    db.prepare('UPDATE projects SET progress_tree_clean_at=? WHERE id=?').run(treeCleanAt, projectId);
    const items = db.prepare('SELECT * FROM progress_items WHERE project_id=?').all(projectId) as Item[];
    const turns = db.prepare('SELECT t.*,s.source_log_ref FROM progress_turns t JOIN sessions s ON s.id=t.session_id WHERE s.project_id=?').all(projectId) as Turn[];
    const attempts = turns.flatMap(turn => parseArray(turn.commit_attempts_json).map((attempt, index) => ({ turn, attempt, key: `${turn.id}:${index}` })));
    const candidates = log.map(c => {
      const matches = attempts.filter(({ attempt }) => attempt && attempt.subject === c.subject && Number.isFinite(Date.parse(attempt.at)) && Date.parse(c.committed_at) >= Date.parse(attempt.at) - 60000 && Date.parse(c.committed_at) <= Date.parse(attempt.at) + 600000);
      return { ...c, matches };
    });
    const linked: Commit[] = candidates.map(c => {
      const sessions = new Set(c.matches.map(m => m.turn.session_id));
      const commitTime = Date.parse(c.committed_at);
      const ordered = [...c.matches].sort((a, b) => {
        const aTime = Date.parse(a.attempt.at), bTime = Date.parse(b.attempt.at);
        const aBefore = aTime <= commitTime, bBefore = bTime <= commitTime;
        return aBefore !== bBefore ? (aBefore ? -1 : 1) : aBefore ? bTime - aTime : aTime - bTime;
      });
      const t = ordered[0]?.turn;
      const originalId = t?.source_log_ref.split('://')[1];
      const original = t && originalId && createHash('sha256').update(`${originalId}\0${t.turn_key}`).digest('hex') === t.origin_key;
      const competing = candidates.some(other => other.hash !== c.hash && other.matches.some(m => c.matches.some(x => x.key === m.key)));
      const certain = !!t && original && sessions.size === 1 && !competing;
      return { hash: c.hash, subject: c.subject, committed_at: c.committed_at, turn_id: certain ? t.id : null, certainty: certain ? 'certain' : 'uncertain' };
    });
    const existing = db.prepare('SELECT commit_hash,committed_at,turn_id,certainty FROM progress_commits WHERE project_id=?').all(projectId) as { commit_hash: string; committed_at: string; turn_id: number | null; certainty: string }[];
    const newlyLinked = linked.filter(c => c.certainty === 'certain' && !existing.some(e => e.commit_hash === c.hash && e.turn_id === c.turn_id && e.certainty === 'certain'));
    const found = new Set(linked.map(c => c.hash));
    for (const c of existing) if (c.committed_at >= since && c.committed_at <= until && !found.has(c.commit_hash)) db.prepare('DELETE FROM progress_commits WHERE project_id=? AND commit_hash=?').run(projectId, c.commit_hash);
    const upsert = db.prepare('INSERT INTO progress_commits (project_id,commit_hash,subject,committed_at,turn_id,certainty,files_json,authored_at) VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(project_id,commit_hash) DO UPDATE SET subject=excluded.subject,committed_at=excluded.committed_at,turn_id=excluded.turn_id,certainty=excluded.certainty,files_json=COALESCE(excluded.files_json,progress_commits.files_json),authored_at=COALESCE(excluded.authored_at,progress_commits.authored_at)');
    for (const c of linked) { const files = fileLog?.get(c.hash); upsert.run(projectId, c.hash, c.subject, c.committed_at, c.turn_id, c.certainty, files ? JSON.stringify(files.files) : null, files?.authored_at ?? null); }
    const assignments = db.prepare('SELECT it.item_id,it.turn_id FROM progress_item_turns it JOIN progress_items i ON i.id=it.item_id WHERE i.project_id=?').all(projectId) as { item_id: number; turn_id: number }[];
    const allCommits = db.prepare('SELECT turn_id,certainty,committed_at,files_json,authored_at FROM progress_commits WHERE project_id=?').all(projectId) as { turn_id: number | null; certainty: string; committed_at: string; files_json: string | null; authored_at: string | null }[];
    const fullPasses = readFullPasses(db, projectId);
    for (const item of items.filter(i => !i.merged_into_id)) {
      const ids = new Set(assignments.filter(a => a.item_id === item.id).map(a => a.turn_id));
      const itemTurns = turns.filter(t => t.is_work === 1 && ids.has(t.id)).sort((a, b) => a.started_at.localeCompare(b.started_at));
      const statusTurns: StatusTurn[] = itemTurns.map(t => ({ ...t, test_runs: parseArray(t.test_runs_json) }));
      const itemCommits = allCommits.filter(c => c.turn_id !== null && ids.has(c.turn_id));
      const belongsTo = (candidate: Item): boolean => {
        const seen = new Set<number>(); let current: Item | undefined = candidate;
        while (current && !seen.has(current.id)) { if (current.id === item.id) return true; seen.add(current.id); current = items.find(i => i.id === current!.merged_into_id); }
        return false;
      };
      const relatedItems = items.filter(belongsTo);
      if (relatedItems.some(i => i.openspec_change_id && (!counts.has(i.id) || counts.get(i.id)!.change !== i.openspec_change_id || counts.get(i.id)!.unreadable))) { warning = true; continue; }
      const related = relatedItems.map(i => counts.get(i.id)?.value).filter((x): x is { ticked: number; unticked: number } => !!x);
      const taskCounts = related.length ? related.reduce((a, b) => ({ ticked: a.ticked + b.ticked, unticked: a.unticked + b.unticked }), { ticked: 0, unticked: 0 }) : null;
      const status = calculateProgressStatus({ turns: statusTurns, commits: itemCommits, file_linked: !!fileLinkedCommits(itemTurns, allCommits), grouping: item.grouping, tree_clean_at: treeCleanAt, full_passes: fullPasses, claims: parseArray(item.claims_json), tasks: taskCounts }).status;
      const changed = item.user_status && item.user_status_at && (itemTurns.some(t => t.finished && t.ended_at && t.ended_at > item.user_status_at!) || (itemCommits.some(c => c.committed_at > item.user_status_at!) || (until > item.user_status_at! && newlyLinked.some(c => c.turn_id !== null && ids.has(c.turn_id))))) ? 1 : item.changed_after_decision;
      const latestFinished = itemTurns.filter(t => t.finished && t.ended_at).map(t => t.ended_at!).sort().at(-1) ?? null;
      const displayed = displayedProgressStatus({ ...item, auto_status: status, latest_finished_at: latestFinished });
      const waiting = displayed === 'needs_confirmation' ? (item.waiting_since ?? until) : null;
      if (status !== item.auto_status || waiting !== item.waiting_since || changed !== item.changed_after_decision) db.prepare('UPDATE progress_items SET auto_status=?,waiting_since=?,changed_after_decision=?,updated_at=? WHERE id=?').run(status, waiting, changed, until, item.id);
    }
  });
  try { transaction.immediate(); return warning ? ['tasks_unreadable'] : []; } catch (error) { return [(error as Error).message === 'lease_lost' ? 'lease_lost' : 'evidence_store_failed']; }
}
