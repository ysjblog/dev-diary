import { describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { openDb } from '../src/db/index.js';
import { refreshProgressEvidence } from '../src/services/progressEvidence.js';
import { buildProgressSnapshot } from '../src/services/progressSnapshot.js';
import { recalculateStoredProgress } from '../src/services/progressActions.js';
import { fileLinkedCommits } from '../src/services/progressFileLink.js';
import { fileKey } from '../src/services/repoIdentity.mjs';

const now = new Date(Math.floor(Date.now() / 1000) * 1000);
const ago = (s: number) => new Date(now.getTime() - s * 1000).toISOString();
const T0 = ago(300), T1 = ago(200), T2 = ago(100);

function setup() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'file-link-')));
  const git = (date: { author: string; committer: string }, ...args: string[]) => execFileSync('git', args, { cwd: root, stdio: 'pipe', env: { ...process.env, GIT_AUTHOR_NAME: 'F', GIT_AUTHOR_EMAIL: 'f@example.invalid', GIT_COMMITTER_NAME: 'F', GIT_COMMITTER_EMAIL: 'f@example.invalid', GIT_AUTHOR_DATE: date.author, GIT_COMMITTER_DATE: date.committer } }).toString().trim();
  mkdirSync(join(root, 'src'));
  git({ author: ago(1000), committer: ago(1000) }, 'init', '-q', '-b', 'main');
  for (const f of ['a', 'b', 'c', 'd']) writeFileSync(join(root, `src/${f}.ts`), '0');
  git({ author: ago(1000), committer: ago(1000) }, 'add', '.'); git({ author: ago(1000), committer: ago(1000) }, 'commit', '-qm', 'base');
  writeFileSync(join(root, 'src/a.ts'), '1'); writeFileSync(join(root, 'src/b.ts'), '1');
  git({ author: T1, committer: T1 }, 'commit', '-qam', 'feat x');
  // Written before the edit and rebased later: only the committer time is after it.
  writeFileSync(join(root, 'src/d.ts'), '1');
  git({ author: ago(400), committer: T1 }, 'commit', '-qam', 'rebased');
  const db = openDb(':memory:');
  db.prepare("INSERT INTO projects (id,name,root_path,tracking_status,created_at) VALUES (1,'p',?,'active','t')").run(root);
  const files = (...names: string[]) => JSON.stringify(names.map(n => [fileKey(root, `src/${n}.ts`), T0]).sort(([a], [b]) => a!.localeCompare(b!)));
  const turn = (id: number, session: string, edited: string | null, attempts: unknown[] = [], editedAt = T0) => {
    db.prepare("INSERT INTO sessions (id,project_id,agent_name,model,start_time,source_log_ref) VALUES (?,1,'codex-cli','m','t',?)").run(id, `codex-cli://${session}`);
    db.prepare("INSERT INTO progress_turns (id,session_id,turn_key,started_at,ended_at,reply_text,text_state,finished,branch,commit_attempts_json,edit_state,test_runs_json,code_edited_at,code_edited_known_at,edited_files_json,origin_key,is_work) VALUES (?,?,'t',?,?,'ok','ok',1,'main',?,'known','[]',?,?,?,?,1)")
      .run(id, id, ago(320), editedAt, JSON.stringify(attempts), editedAt, editedAt, edited, createHash('sha256').update(`${session}\0t`).digest('hex'));
    db.prepare("INSERT INTO progress_items (id,project_id,title,grouping,auto_status,created_at,updated_at) VALUES (?,1,?,'user','in_progress','t','t')").run(id, `item ${id}`);
    db.prepare("INSERT INTO progress_item_turns (turn_id,item_id,assigned_by) VALUES (?,?,'user')").run(id, id);
  };
  turn(1, 'direct', files('a', 'b'), [{ subject: 'feat x', at: T1 }, { subject: 'rebased', at: T1 }]);
  turn(2, 'other', files('a', 'b'));
  turn(3, 'missing', files('a', 'c'));
  turn(4, 'late', JSON.stringify([[fileKey(root, 'src/a.ts'), T2]]), [], T2);
  turn(5, 'rebase', files('d'));
  turn(6, 'unreadable', null);
  turn(7, 'docs', '[]');
  return { root, db, files };
}
const status = (db: ReturnType<typeof openDb>, id: number) => (db.prepare('SELECT auto_status AS s FROM progress_items WHERE id=?').get(id) as { s: string }).s;

describe('commits linked through files', () => {
  it('links a commit made in another conversation, file by file by author time', async () => {
    const { db } = setup();
    expect(await refreshProgressEvidence(db, 1, now)).toEqual([]);
    expect(status(db, 1)).toBe('done');
    expect(status(db, 2)).toBe('done');
    for (const id of [3, 4, 5, 6, 7]) expect(status(db, id)).not.toBe('done');
    const cards = Object.values(buildProgressSnapshot(db, 1).columns).flat();
    const card = (id: number) => cards.find(c => c.id === id)!;
    expect(card(2).commits).toEqual([expect.objectContaining({ subject: 'feat x', linked_by: 'files', certainty: 'certain' })]);
    expect(card(2).evidence_present).toEqual({ certain_commit: true, test_result: false });
    expect(card(2).missing_evidence).toEqual([]);
    expect(card(1).commits.map(c => c.linked_by)).toEqual(['direct', 'direct']);
    expect(card(3).commits).toEqual([]);
    // Recalculating one item after a user action gives the same answer.
    recalculateStoredProgress(db, 2, now.toISOString());
    expect(status(db, 2)).toBe('done');
  });
  it('does not mark a user decision as changed', async () => {
    const { db } = setup();
    db.prepare("UPDATE progress_items SET user_status='in_progress',user_status_at=? WHERE id IN (1,2)").run(ago(250));
    await refreshProgressEvidence(db, 1, now);
    const changed = db.prepare('SELECT id,changed_after_decision AS c FROM progress_items WHERE id IN (1,2) ORDER BY id').all();
    expect(changed).toEqual([{ id: 1, c: 1 }, { id: 2, c: 0 }]);
  });
  it('only lends commits already linked as certain to a turn of the project', async () => {
    const { db } = setup();
    db.exec("UPDATE progress_turns SET commit_attempts_json='[]' WHERE id=1");
    await refreshProgressEvidence(db, 1, now);
    expect(status(db, 2)).not.toBe('done');
    expect(db.prepare("SELECT files_json IS NOT NULL AS f, authored_at FROM progress_commits WHERE subject='feat x'").get()).toEqual({ f: 1, authored_at: T1 });
  });
  it('keeps stored file lists when a later refresh cannot read them', () => {
    const turns = [{ edit_state: 'known', edited_files_json: JSON.stringify([['k', T0]]) }];
    const lend = { certainty: 'certain', turn_id: 9, files_json: '["k"]', authored_at: T1 };
    expect(fileLinkedCommits(turns, [lend])).toEqual([lend]);
    expect(fileLinkedCommits(turns, [{ ...lend, files_json: null }])).toBeNull();
    expect(fileLinkedCommits(turns, [{ ...lend, certainty: 'uncertain' }])).toBeNull();
    expect(fileLinkedCommits(turns, [{ ...lend, turn_id: null }])).toBeNull();
    expect(fileLinkedCommits([{ ...turns[0]!, edit_state: 'unknown' }], [lend])).toBeNull();
    expect(fileLinkedCommits([], [lend])).toBeNull();
  });
});
