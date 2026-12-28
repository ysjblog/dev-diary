import { execFile } from 'node:child_process';
import type { DB } from '../db/index.js';
import { maskConversationText } from './maskConversationText.mjs';
import { checkoutOf, fileKey } from './repoIdentity.mjs';

export type FileCommit = { hash: string; authored_at: string; files: string[] };
export type LinkTurn = { edit_state: string; edited_files_json?: string | null };
export type LinkCommit = { certainty: string; turn_id: number | null; files_json?: string | null; authored_at?: string | null };

const instant = (at: string | null | undefined) => at ? Date.parse(at) : NaN;

/**
 * Files changed by each non-merge commit of the last window, as hashes of repository and
 * path relative to the top level. A separate bounded query: when it fails, only linking
 * through files is unavailable.
 */
export function gitFileLog(root: string, since: string, until: string): Promise<Map<string, FileCommit>> {
  return new Promise((resolve, reject) => {
    const identity = checkoutOf(root)?.identity;
    if (!identity) { reject(new Error('repository_unknown')); return; }
    execFile('git', ['--no-pager', '-c', 'core.hooksPath=/dev/null', '-c', 'log.showSignature=false', '-c', 'core.quotePath=false', 'log', '--all', '--no-merges', '--name-only', '--no-renames', '-z', '--no-ext-diff', '--no-textconv', '--no-show-signature', `--since-as-filter=${since}`, `--until=${until}`, '--format=%x01%H%x00%aI'],
      { cwd: root, timeout: 10000, maxBuffer: 16 * 1024 * 1024, encoding: 'utf8', env: { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_'))), GIT_OPTIONAL_LOCKS: '0', GIT_PAGER: 'cat', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' } }, (error, stdout) => {
        if (error) { reject(new Error('git_files_unreadable')); return; }
        try {
          const records = stdout.split('\x01'); if (records.shift() !== '') throw new Error();
          const result = new Map<string, FileCommit>();
          for (const record of records) {
            const parts = record.split('\0'); if (parts.pop() !== '') throw new Error();
            const [hash, date, ...names] = parts;
            if (!hash || !/^[a-f0-9]{40,64}$/.test(hash) || !Number.isFinite(instant(date))) throw new Error();
            if (names.length) { if (!names[0]!.startsWith('\n')) throw new Error(); names[0] = names[0]!.slice(1); }
            // A path that masking would change cannot match an edit record, which is never hashed then.
            const files = names.filter(name => { const m = maskConversationText(name); return name && m.ok && m.value === name; }).map(name => fileKey(identity, name));
            result.set(hash, { hash, authored_at: new Date(instant(date)).toISOString(), files: [...new Set(files)].sort() });
          }
          resolve(result);
        } catch { reject(new Error('git_files_unreadable')); }
      });
  });
}

function editedFiles(value: string | null | undefined): [string, string][] | null {
  if (value == null) return null;
  try {
    const parsed: unknown = JSON.parse(value);
    if (!Array.isArray(parsed) || !parsed.every(x => Array.isArray(x) && x.length === 2 && typeof x[0] === 'string' && typeof x[1] === 'string' && Number.isFinite(instant(x[1])))) return null;
    return parsed as [string, string][];
  } catch { return null; }
}

/**
 * The commits that link an item through its files, earliest qualifying one per file, or
 * null when there is no such link. Only commits already linked as certain to some turn of
 * the project count, and each edited code file needs one authored no earlier than the
 * item's latest file-tool edit of that file. Guessed edits are judged by the status rule.
 */
export function fileLinkedCommits<C extends LinkCommit>(turns: LinkTurn[], commits: C[]): C[] | null {
  if (!turns.length) return null;
  const latest = new Map<string, number>();
  for (const turn of turns) {
    if (turn.edit_state === 'unknown') return null;
    const files = editedFiles(turn.edited_files_json);
    if (!files) return null;
    for (const [file, at] of files) latest.set(file, Math.max(latest.get(file) ?? -Infinity, instant(at)));
  }
  if (!latest.size) return null;
  const lendable = commits.map(c => ({ c, at: instant(c.authored_at), files: c.certainty === 'certain' && c.turn_id !== null && c.files_json ? (() => { try { const f: unknown = JSON.parse(c.files_json!); return Array.isArray(f) ? new Set(f) : null; } catch { return null; } })() : null }))
    .filter(x => x.files && Number.isFinite(x.at)).sort((a, b) => a.at - b.at);
  const chosen = new Set<C>();
  for (const [file, at] of latest) {
    const match = lendable.find(x => x.files!.has(file) && x.at >= at);
    if (!match) return null;
    chosen.add(match.c);
  }
  return [...chosen];
}

export type StoredCommit = { commit_hash: string; subject: string; committed_at: string; turn_id: number | null; certainty: string; files_json: string | null; authored_at: string | null };
/** Every stored commit of a project, with the file lists used for linking through files. */
export function readProjectCommits(db: DB, projectId: number): StoredCommit[] {
  return db.prepare('SELECT commit_hash,subject,committed_at,turn_id,certainty,files_json,authored_at FROM progress_commits WHERE project_id=?').all(projectId) as StoredCommit[];
}
