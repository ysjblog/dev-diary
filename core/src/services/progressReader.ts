import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { DB } from '../db/index.js';
import { safeSourceToken, sortedJsonlFiles } from './cliLogParser.js';
import { refreshProgressEvidence, PROGRESS_WINDOW_DAYS } from './progressEvidence.js';

const LIMIT = 8 * 1024 * 1024;
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
type Session = { id: number; project_id: number; title: string | null; start_time: string; source_log_ref: string };
type Turn = { session_id: string; contained_session_id: string; turn_key: string; origin_key: string; started_at: string; ended_at: string | null; request_text: string; reply_text: string | null; text_state: string; finished: boolean; models: unknown[]; efforts: unknown[]; branch: string | null; commit_attempts: unknown[]; edit_state: string; test_runs: unknown[]; code_edited_at: string | null; code_edited_known_at: string | null; edited_files?: Record<string, string> | null; change_ids: unknown[] };
type Output = { sessions: { session_id: string; title: string | null }[]; turns: Turn[]; malformed_count: number; partial: boolean };
export interface ProgressReaderOptions { claudeRoots: string[]; codexRoots: string[]; now?: Date; budgetMs?: number; perFileTimeoutMs?: number }
export interface ProgressReaderResult { files_read: number; files_unreadable: number; files_remaining: number; turns_stored: number; warnings: string[] }

function readFile(kind: string, path: string, since: string, roots: string[], timeout: number): Promise<Output> {
  return new Promise((resolve, reject) => {
    execFile(process.execPath, [fileURLToPath(new URL(`./${kind}TurnWorker.mjs`, import.meta.url)), path, String(LIMIT), since, JSON.stringify(roots)], { timeout, maxBuffer: LIMIT, encoding: 'utf8' }, (error, stdout, stderr) => {
      if (error) { reject(new Error(error.killed ? 'timeout' : /^(over_size|unreadable|output_limit)$/.test(stderr.trim()) ? stderr.trim() : 'worker_failed')); return; }
      try {
        const result = JSON.parse(stdout) as Output;
        if (!Array.isArray(result.sessions) || !Array.isArray(result.turns) || typeof result.partial !== 'boolean' || typeof result.malformed_count !== 'number') throw new Error();
        resolve(result);
      } catch { reject(new Error('worker_invalid')); }
    });
  });
}

/** Reading once a day covers a full day of conversations, so it gets more time than a scan. */
export const DAILY_PROGRESS_READ_BUDGET_MS = 300_000;
// The nightly run reads progress. Two spare hours let it go first on the hourly cycle.
const PROGRESS_CATCH_UP_MS = 26 * 3600_000;

export function progressReadOverdue(db: DB, now: Date): boolean {
  const { last } = db.prepare('SELECT MAX(read_at) AS last FROM progress_sources').get() as { last: string | null };
  return !last || now.getTime() - Date.parse(last) >= PROGRESS_CATCH_UP_MS;
}

// The visible card where turns of a conversation wait for grouping.
function provisionalCard(db: DB, sessionId: number, projectId: number, title: string | null, now: Date): number {
  const item = db.prepare("SELECT i.id FROM progress_items i JOIN progress_item_turns it ON it.item_id=i.id JOIN progress_turns t ON t.id=it.turn_id WHERE t.session_id=? AND i.project_id=? AND i.grouping='provisional' AND i.user_status IS NULL AND i.merged_into_id IS NULL AND NOT EXISTS (SELECT 1 FROM progress_item_events e WHERE e.item_id=i.id) ORDER BY i.id LIMIT 1").get(sessionId, projectId) as { id: number } | undefined;
  return item?.id ?? Number(db.prepare("INSERT INTO progress_items (project_id,title,grouping,auto_status,created_at,updated_at) VALUES (?,?,'provisional','in_progress',?,?)").run(projectId, title || 'Untitled', now.toISOString(), now.toISOString()).lastInsertRowid);
}

// A turn that became work after its waiting card was merged away would never be shown or grouped.
function restoreHiddenTurns(db: DB, now: Date): void {
  db.transaction(() => {
    const hidden = db.prepare(`SELECT t.id, t.session_id, s.project_id, COALESCE(NULLIF(s.title,''), substr(t.request_text,1,60)) AS title
      FROM progress_turns t JOIN sessions s ON s.id=t.session_id JOIN progress_item_turns it ON it.turn_id=t.id JOIN progress_items i ON i.id=it.item_id
      WHERE t.is_work=1 AND it.assigned_by='provisional' AND i.merged_into_id IS NOT NULL ORDER BY t.id`).all() as { id: number; session_id: number; project_id: number; title: string | null }[];
    for (const turn of hidden) db.prepare('UPDATE progress_item_turns SET item_id=? WHERE turn_id=?').run(provisionalCard(db, turn.session_id, turn.project_id, turn.title, now), turn.id);
  }).immediate();
}

export async function runProgressReader(db: DB, options: ProgressReaderOptions): Promise<ProgressReaderResult> {
  const now = options.now ?? new Date();
  const since = new Date(now.getTime() - PROGRESS_WINDOW_DAYS * 86400_000).toISOString();
  const deadline = Date.now() + Math.max(0, options.budgetMs ?? 60_000);
  // Codex moves archived sessions to another folder and compresses older files.
  const sources = [
    ['claude', options.claudeRoots, ['projects'], ['.jsonl']],
    ['codex', options.codexRoots, ['sessions', 'archived_sessions'], ['.jsonl', '.jsonl.zst']],
  ] as const;
  const files = sources.flatMap(([kind, roots, subdirs, extensions]) => roots.flatMap(root => subdirs.flatMap(subdir => {
    const dir = join(root, subdir);
    try { if (lstatSync(root).isSymbolicLink() || lstatSync(dir).isSymbolicLink()) return []; } catch { return []; }
    return sortedJsonlFiles(dir, Number.MAX_SAFE_INTEGER, undefined, undefined, extensions).filter(file => file.mtimeMs >= Date.parse(since)).map(file => ({ ...file, kind }));
  }))).sort((a, b) => b.mtimeMs - a.mtimeMs || a.path.localeCompare(b.path));
  const result: ProgressReaderResult = { files_read: 0, files_unreadable: 0, files_remaining: 0, turns_stored: 0, warnings: [] };
  const sessions = db.prepare('SELECT id, project_id, title, start_time, source_log_ref FROM sessions').all() as Session[];
  const tracked = new Map(sessions.map(s => [s.source_log_ref, s]));
  const projectRoots = (db.prepare('SELECT root_path AS path FROM projects UNION SELECT path FROM project_worktrees').all() as { path: string }[]).map(row => row.path).sort((a, b) => b.length - a.length);
  const trackedHashes = new Set(sessions.map(s => hash(s.source_log_ref)));
  const source = db.prepare('SELECT * FROM progress_sources WHERE source_key = ?');
  const saveSource = db.prepare('INSERT INTO progress_sources (source_key,mtime,session_id,state,reason,read_at) VALUES (?,?,?,?,?,?) ON CONFLICT(source_key) DO UPDATE SET mtime=excluded.mtime,session_id=excluded.session_id,state=excluded.state,reason=excluded.reason,read_at=excluded.read_at');
  const prefix = (kind: string) => kind === 'claude' ? 'claude-code://' : 'codex-cli://';
  // Include an extractor revision in the cache metadata of every transcript.
  // Rows from an older revision (or a bare array) are re-read once.
  const extractorRevision = 8;
  const needsRead = (file: typeof files[number]) => {
    const previous = source.get(hash(file.path)) as { mtime: number; state: string; reason: string | null; read_at: string } | undefined;
    if (previous?.mtime !== file.mtimeMs) return true;
    if (previous.state === 'unreadable') return now.getTime() - Date.parse(previous.read_at) >= 86400_000;
    try {
      const cache = JSON.parse(previous.reason ?? '[]');
      if (cache?.revision !== extractorRevision) return true;
      const pending = cache.pending;
      return !Array.isArray(pending) || pending.some(x => trackedHashes.has(x));
    } catch { return true; }
  };
  for (let index = 0; index < files.length; index++) {
    const file = files[index]!; const key = hash(file.path);
    if (!needsRead(file)) continue;
    const remaining = deadline - Date.now();
    if (remaining <= 0) { result.files_remaining = files.slice(index).filter(needsRead).length; break; }
    let output: Output;
    try {
      output = await readFile(file.kind, file.path, since, projectRoots, Math.max(1, Math.min(remaining, options.perFileTimeoutMs ?? 30_000)));
      if (output.malformed_count && !output.turns.length) throw new Error('malformed');
    } catch (error) {
      if (Date.now() >= deadline) { result.files_remaining = files.slice(index).filter(needsRead).length; break; }
      const code = error instanceof Error ? error.message : 'worker_failed';
      saveSource.run(key, file.mtimeMs, null, 'unreadable', code, now.toISOString());
      result.files_unreadable++; if (!result.warnings.includes(code)) result.warnings.push(code); continue;
    }
    const ref = (id: string) => prefix(file.kind) + safeSourceToken(id);
    const pending = output.sessions.map(s => ref(s.session_id)).filter(r => !tracked.has(r)).map(hash);
    const titles = new Map(output.sessions.filter(s => s.title).map(s => [ref(s.session_id), s.title]));
    const transaction = db.transaction(() => {
      let turnsStored = 0;
      for (const s of output.sessions) {
        const target = tracked.get(ref(s.session_id));
        if (target && s.title && target.title !== s.title) { db.prepare('UPDATE sessions SET title = ? WHERE id = ?').run(s.title, target.id); }
      }
      for (const turn of output.turns) {
        const original = tracked.get(ref(turn.session_id));
        const contained = tracked.get(ref(turn.contained_session_id));
        const existing = db.prepare('SELECT * FROM progress_turns WHERE origin_key = ?').get(turn.origin_key) as Record<string, unknown> | undefined;
        const existingSession = existing && sessions.find(s => s.id === existing.session_id);
        const target = original ?? [contained, existingSession].filter((s): s is Session => Boolean(s)).sort((a, b) => a.start_time.localeCompare(b.start_time) || a.id - b.id)[0];
        if (!target) continue;
        if (existing && ((turn.contained_session_id !== turn.session_id && !(existing.finished === 0 && turn.finished)) || (existing.finished === 1 && !turn.finished))) {
          if (existing.session_id !== target.id) db.prepare('UPDATE progress_turns SET session_id=? WHERE id=?').run(target.id, existing.id);
          turnsStored++;
          continue;
        }
        // Reading the same text again must not undo the provider's decision that it was no work.
        const isWork = existing?.is_work === 0 && existing.finished === Number(turn.finished) && existing.request_text === turn.request_text && existing.reply_text === turn.reply_text ? 0 : 1;
        const values = [target.id, turn.turn_key, turn.started_at, turn.ended_at, turn.request_text, turn.reply_text, turn.text_state, Number(turn.finished), JSON.stringify(turn.models), JSON.stringify(turn.efforts), turn.branch, JSON.stringify(turn.commit_attempts), turn.edit_state, JSON.stringify(turn.test_runs), turn.code_edited_at, turn.code_edited_known_at, turn.origin_key, JSON.stringify(turn.change_ids), isWork, turn.edited_files ? JSON.stringify(Object.entries(turn.edited_files).sort(([a], [b]) => a.localeCompare(b))) : null];
        const columns = ['session_id','turn_key','started_at','ended_at','request_text','reply_text','text_state','finished','models_json','efforts_json','branch','commit_attempts_json','edit_state','test_runs_json','code_edited_at','code_edited_known_at','origin_key','change_ids_json','is_work','edited_files_json'];
        if (existing) {
          if (columns.some((c, i) => existing[c] !== values[i])) db.prepare(`UPDATE progress_turns SET ${columns.map(c => `${c}=?`).join(',')} WHERE id=?`).run(...values, existing.id);
        } else {
          const inserted = db.prepare(`INSERT INTO progress_turns (${columns.join(',')}) VALUES (${columns.map(() => '?').join(',')})`).run(...values);
          const itemId = provisionalCard(db, target.id, target.project_id, titles.get(target.source_log_ref) || target.title || turn.request_text.slice(0, 60), now);
          db.prepare("INSERT INTO progress_item_turns (turn_id,item_id,assigned_by) VALUES (?,?,'provisional')").run(inserted.lastInsertRowid, itemId);
        }
        turnsStored++;
      }
      saveSource.run(key, file.mtimeMs, null, output.partial ? 'partial' : 'read', JSON.stringify({revision:extractorRevision, pending}), now.toISOString());
      return turnsStored;
    });
    try {
      result.turns_stored += transaction.immediate();
      for (const s of output.sessions) { const target = tracked.get(ref(s.session_id)); if (target && s.title) target.title = s.title; }
      result.files_read++;
    } catch {
      if (!result.warnings.includes('store_failed')) result.warnings.push('store_failed');
    }
  }
  try { restoreHiddenTurns(db, now); } catch { if (!result.warnings.includes('store_failed')) result.warnings.push('store_failed'); }
  const projects = db.prepare("SELECT DISTINCT p.id FROM projects p JOIN progress_items i ON i.project_id=p.id WHERE p.ignored=0 AND p.scan_paused=0 AND i.merged_into_id IS NULL").all() as { id: number }[];
  for (const project of projects) {
    for (const warning of await refreshProgressEvidence(db, project.id, now)) if (!result.warnings.includes(warning)) result.warnings.push(warning);
  }
  return result;
}
