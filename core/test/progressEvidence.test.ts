import { buildProgressSnapshot } from '../src/services/progressSnapshot.js';
import { recalculateStoredProgress } from '../src/services/progressActions.js';
import { describe, expect, it } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../src/db/index.js';
import { refreshProgressEvidence } from '../src/services/progressEvidence.js';

describe('progress evidence refresh', () => {
  it('keeps statuses when git cannot be read', async () => {
    const root = mkdtempSync(join(tmpdir(), 'evidence-fixture-')); const db = openDb(':memory:');
    db.prepare("INSERT INTO projects (id,name,root_path,tracking_status,created_at) VALUES (1,'fixture',?,'active','t')").run(root);
    db.exec("INSERT INTO progress_items (id,project_id,title,grouping,auto_status,created_at,updated_at) VALUES (1,1,'fixture','user','done','t','t')");
    expect(await refreshProgressEvidence(db, 1)).toContain('git_unreadable');
    expect(db.prepare('SELECT auto_status FROM progress_items').get()).toEqual({ auto_status: 'done' }); db.close();
  });
});

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';

describe('temporary git evidence', () => {
  it('links an original turn, replaces an amended commit, and preserves revision', async () => {
    const root = mkdtempSync(join(tmpdir(), 'evidence-git-')); const now = new Date(); const at = now.toISOString();
    const git = (...args: string[]) => execFileSync('git', args, { cwd: root, env: { ...process.env, GIT_AUTHOR_NAME: 'Fixture', GIT_AUTHOR_EMAIL: 'fixture@example.invalid', GIT_COMMITTER_NAME: 'Fixture', GIT_COMMITTER_EMAIL: 'fixture@example.invalid', GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at }, stdio: 'pipe' }).toString().trim();
    git('init'); writeFileSync(join(root, 'file.txt'), 'one'); git('add', 'file.txt'); git('commit', '-m', 'fixture subject');
    const firstHash = git('rev-parse', 'HEAD'); const db = openDb(':memory:');
    db.prepare("INSERT INTO projects (id,name,root_path,tracking_status,created_at) VALUES (1,'fixture',?,'active','t')").run(root);
    db.exec("INSERT INTO sessions (id,project_id,agent_name,model,start_time,source_log_ref) VALUES (1,1,'codex-cli','m','t','codex-cli://fixture'); INSERT INTO progress_items (id,project_id,title,grouping,auto_status,created_at,updated_at) VALUES (1,1,'fixture','user','in_progress','t','t')");
    const origin = createHash('sha256').update('fixture\0turn').digest('hex');
    db.prepare("INSERT INTO progress_turns (id,session_id,turn_key,started_at,ended_at,reply_text,text_state,finished,branch,commit_attempts_json,edit_state,test_runs_json,origin_key,is_work) VALUES (1,1,'turn',?,?, 'finished','ok',1,'main',?,'known',?,?,1)").run(at, at, JSON.stringify([{ subject: 'fixture subject', at }]), JSON.stringify([{ command_hash: 'test', outcome: 'passed', ended_at: at }]), origin);
    db.exec("INSERT INTO progress_item_turns (turn_id,item_id,assigned_by) VALUES (1,1,'user')");
    expect(await refreshProgressEvidence(db, 1, new Date(now.getTime() + 2000))).toEqual([]);
    expect(db.prepare('SELECT commit_hash,certainty,turn_id FROM progress_commits').get()).toEqual({ commit_hash: firstHash, certainty: 'certain', turn_id: 1 });
    expect(db.prepare('SELECT auto_status,revision FROM progress_items').get()).toEqual({ auto_status: 'done', revision: 0 });
    db.exec("INSERT INTO sessions (id,project_id,agent_name,model,start_time,source_log_ref) VALUES (2,1,'codex-cli','m','t','codex-cli://other')");
    const otherOrigin = createHash('sha256').update('other\0turn').digest('hex');
    db.prepare("INSERT INTO progress_turns (id,session_id,turn_key,started_at,ended_at,text_state,finished,commit_attempts_json,edit_state,origin_key,is_work) VALUES (2,2,'turn',?,?,'ok',1,?,'known',?,1)").run(at, at, JSON.stringify([{ subject: 'fixture subject', at }]), otherOrigin);
    expect(await refreshProgressEvidence(db, 1, new Date(now.getTime() + 2000))).toEqual([]);
    expect(db.prepare('SELECT certainty,turn_id FROM progress_commits').get()).toEqual({ certainty: 'uncertain', turn_id: null });
    db.exec('DELETE FROM progress_turns WHERE id=2');
    db.prepare("INSERT INTO progress_commits (project_id,commit_hash,subject,committed_at,turn_id,certainty) VALUES (1,'old','old','2020-01-01T00:00:00.000Z',1,'certain')").run();
    writeFileSync(join(root, 'file.txt'), 'two'); git('add', 'file.txt'); git('commit', '--amend', '--no-edit'); const amended = git('rev-parse', 'HEAD');
    expect(amended).not.toBe(firstHash); expect(await refreshProgressEvidence(db, 1, new Date(now.getTime() + 2000))).toEqual([]);
    expect(db.prepare("SELECT commit_hash,certainty,turn_id FROM progress_commits WHERE commit_hash != 'old'").all()).toEqual([{ commit_hash: amended, certainty: 'certain', turn_id: 1 }]);
    expect(db.prepare("SELECT count(*) AS n FROM progress_commits WHERE commit_hash='old'").get()).toEqual({ n: 1 });
    expect(db.prepare('SELECT count(*) AS n FROM progress_items').get()).toEqual({ n: 1 }); db.close();
  });
});

import { mkdirSync, symlinkSync } from 'node:fs';
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'evidence-cases-')); const now = new Date(); const at = new Date(Math.floor(now.getTime() / 1000) * 1000).toISOString();
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, env: { ...process.env, GIT_AUTHOR_NAME: 'Fixture', GIT_AUTHOR_EMAIL: 'fixture@example.invalid', GIT_COMMITTER_NAME: 'Fixture', GIT_COMMITTER_EMAIL: 'fixture@example.invalid', GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at }, stdio: 'pipe' }).toString().trim();
  git('init'); const db = openDb(':memory:');
  db.prepare("INSERT INTO projects (id,name,root_path,tracking_status,created_at) VALUES (1,'fixture',?,'active','t')").run(root);
  db.exec("INSERT INTO sessions (id,project_id,agent_name,model,start_time,source_log_ref) VALUES (1,1,'codex-cli','m','t','codex-cli://fixture'); INSERT INTO progress_items (id,project_id,title,grouping,auto_status,created_at,updated_at) VALUES (1,1,'fixture','user','in_progress','t','t')");
  const commit = (subject: string) => git('commit', '--allow-empty', '-m', subject);
  const turn = (id: number, attempts: { subject: string; at: string }[], originSession = 'fixture') => {
    const key = `turn${id}`; const origin = createHash('sha256').update(`${originSession}\0${key}`).digest('hex');
    db.prepare("INSERT INTO progress_turns (id,session_id,turn_key,started_at,ended_at,reply_text,text_state,finished,branch,commit_attempts_json,edit_state,test_runs_json,origin_key,is_work) VALUES (?,1,?,?,?,'finished','ok',1,'main',?,'known',?,?,1)").run(id, key, at, at, JSON.stringify(attempts), JSON.stringify([{ command_hash: 'test', outcome: 'passed', ended_at: at }]), origin);
    db.prepare("INSERT INTO progress_item_turns (turn_id,item_id,assigned_by) VALUES (?,1,'user')").run(id);
  };
  return { root, now, at, db, commit, turn, refresh: () => refreshProgressEvidence(db, 1, new Date(now.getTime() + 2000)) };
}

describe('evidence regression cases', () => {
  it('clears a failed test after a full passing run in another conversation, in every place that shows the status', async () => {
    const f = fixture(); f.commit('work'); const t = (s: number) => new Date(Date.parse(f.at) + s * 1000).toISOString();
    f.turn(1, [{ subject: 'work', at: f.at }]);
    const runs = (list: object[]) => JSON.stringify(list);
    f.db.prepare('UPDATE progress_turns SET test_runs_json=? WHERE id=1').run(runs([{ command_hash: 'a', covers: [], covered_by: ['all'], run_branch: 'main', outcome: 'failed', ended_at: t(-60) }, { command_hash: 'b', covers: [], covered_by: ['all'], run_branch: 'main', outcome: 'passed', ended_at: f.at }]));
    const status = () => (f.db.prepare('SELECT auto_status AS s FROM progress_items').get() as { s: string }).s;
    const missing = () => Object.values(buildProgressSnapshot(f.db, 1).columns).flat()[0]!.missing_evidence;
    await f.refresh(); expect(status()).toBe('needs_confirmation'); expect(missing()).toEqual(['failed_test_not_rerun']);
    f.db.exec("INSERT INTO sessions (id,project_id,agent_name,model,start_time,source_log_ref) VALUES (2,1,'codex-cli','m','t','codex-cli://other')");
    f.db.prepare("INSERT INTO progress_turns (id,session_id,turn_key,started_at,ended_at,text_state,finished,branch,edit_state,test_runs_json,origin_key,is_work) VALUES (2,2,'full',?,?,'ok',1,'main','known',?,'other-origin',1)").run(f.at, f.at, runs([{ command_hash: 'c', covers: ['all'], covered_by: ['all'], run_branch: 'main', outcome: 'passed', ended_at: t(1) }]));
    await f.refresh(); expect(status()).toBe('done'); expect(missing()).toEqual([]);
    f.db.exec("UPDATE progress_items SET auto_status='in_progress'"); recalculateStoredProgress(f.db, 1, f.at); expect(status()).toBe('done');
    // The other turn began on main but ran its tests on another branch.
    const other = (branch: string | null) => f.db.prepare("UPDATE progress_turns SET test_runs_json=json_set(test_runs_json,'$[0].run_branch',?) WHERE id=2").run(branch);
    for (const branch of ['fix/b', null]) { other(branch); await f.refresh(); expect(status()).toBe('needs_confirmation'); }
    other('main');
    // Another project's full run does not count.
    f.db.prepare("INSERT INTO projects (id,name,root_path,tracking_status,created_at) VALUES (2,'other','/other','active','t')").run(); f.db.exec('UPDATE sessions SET project_id=2 WHERE id=2');
    await f.refresh(); expect(status()).toBe('needs_confirmation'); f.db.close();
  });
  it('links two different attempts in one turn to their own commits', async () => {
    const f = fixture(); f.commit('first'); f.commit('second'); f.turn(1, [{ subject: 'first', at: f.at }, { subject: 'second', at: f.at }]);
    expect(await f.refresh()).toEqual([]); expect(f.db.prepare('SELECT certainty,turn_id FROM progress_commits ORDER BY subject').all()).toEqual([{ certainty: 'certain', turn_id: 1 }, { certainty: 'certain', turn_id: 1 }]); f.db.close();
  });
  it('chooses the latest matching retry before a commit in one session', async () => {
    const f = fixture(); f.commit('retry'); f.turn(1, [{ subject: 'retry', at: new Date(Date.parse(f.at) - 60000).toISOString() }]); f.turn(2, [{ subject: 'retry', at: f.at }]);
    expect(await f.refresh()).toEqual([]); expect(f.db.prepare('SELECT certainty,turn_id FROM progress_commits').get()).toEqual({ certainty: 'certain', turn_id: 2 }); f.db.close();
  });
  it('marks two commits matching one attempt uncertain', async () => {
    const f = fixture(); f.commit('same'); f.commit('same'); f.turn(1, [{ subject: 'same', at: f.at }]);
    expect(await f.refresh()).toEqual([]); expect(f.db.prepare('SELECT certainty FROM progress_commits').all()).toEqual([{ certainty: 'uncertain' }, { certainty: 'uncertain' }]); f.db.close();
  });
  it('does not treat a copied fork as an original', async () => {
    const f = fixture(); f.commit('fork'); f.turn(1, [{ subject: 'fork', at: f.at }], 'other');
    expect(await f.refresh()).toEqual([]); expect(f.db.prepare('SELECT certainty,turn_id FROM progress_commits').get()).toEqual({ certainty: 'uncertain', turn_id: null }); f.db.close();
  });
  it('matches masked subjects', async () => {
    const f = fixture(); const { maskConversationText } = await import('../src/services/maskConversationText.mjs'); const subject = 'update /Users/example/x'; const masked = maskConversationText(subject); if (!masked.ok) throw new Error('mask failed');
    f.commit(subject); f.turn(1, [{ subject: masked.value, at: f.at }]); expect(await f.refresh()).toEqual([]); expect(f.db.prepare('SELECT certainty,subject FROM progress_commits').get()).toEqual({ certainty: 'certain', subject: masked.value }); f.db.close();
  });
  it('uses displayed status for moved and rejected items waiting times', async () => {
    const f = fixture(); f.commit('done'); f.turn(1, [{ subject: 'done', at: f.at }]); f.db.exec("UPDATE progress_items SET user_status='needs_confirmation',user_status_at='2020-01-01' WHERE id=1");
    expect(await f.refresh()).toEqual([]); expect(f.db.prepare('SELECT auto_status,waiting_since FROM progress_items').get()).toMatchObject({ auto_status: 'done', waiting_since: expect.any(String) });
    f.db.exec("UPDATE progress_items SET user_status='in_progress',user_status_at='2020-01-01',rejected_at='2020-01-01',waiting_since=NULL WHERE id=1");
    expect(await f.refresh()).toEqual([]); expect(f.db.prepare('SELECT auto_status,waiting_since FROM progress_items').get()).toMatchObject({ auto_status: 'done', waiting_since: expect.any(String) }); f.db.close();
  });
  it('uses item decisions changed while git is running', async () => {
    const f = fixture(); f.commit('done'); f.turn(1, [{ subject: 'done', at: f.at }]); const pending = f.refresh(); f.db.exec("UPDATE progress_items SET user_status='needs_confirmation',user_status_at='2020-01-01',waiting_since='2020-01-02' WHERE id=1");
    expect(await pending).toEqual([]); expect(f.db.prepare('SELECT user_status,waiting_since FROM progress_items').get()).toEqual({ user_status: 'needs_confirmation', waiting_since: '2020-01-02' }); f.db.close();
  });
  it('keeps an unreadable tasks item unchanged while saving commits and updating others', async () => {
    const f = fixture(); f.commit('done'); f.turn(1, [{ subject: 'done', at: f.at }]); mkdirSync(join(f.root, 'openspec', 'changes', 'broken'), { recursive: true }); symlinkSync(join(f.root, 'missing'), join(f.root, 'openspec', 'changes', 'broken', 'tasks.md'));
    f.db.exec("UPDATE progress_items SET openspec_change_id='broken' WHERE id=1; INSERT INTO progress_items (id,project_id,title,grouping,auto_status,created_at,updated_at) VALUES (2,1,'other','user','done','t','t')");
    expect(await f.refresh()).toContain('tasks_unreadable'); expect(f.db.prepare('SELECT id,auto_status FROM progress_items ORDER BY id').all()).toEqual([{ id: 1, auto_status: 'in_progress' }, { id: 2, auto_status: 'in_progress' }]); expect(f.db.prepare('SELECT certainty FROM progress_commits').get()).toEqual({ certainty: 'certain' }); f.db.close();
  });
  it('treats a missing or archived change as absent', async () => {
    const f = fixture(); f.commit('done'); f.turn(1, [{ subject: 'done', at: f.at }]); f.db.exec("UPDATE progress_items SET openspec_change_id='archived' WHERE id=1"); expect(await f.refresh()).toEqual([]); expect(f.db.prepare('SELECT auto_status FROM progress_items').get()).toEqual({ auto_status: 'done' }); f.db.close();
  });
  it('does not change existing commit rows when git fails', async () => {
    const f = fixture(); f.db.exec("INSERT INTO progress_commits (project_id,commit_hash,subject,committed_at,certainty) VALUES (1,'existing','old','2026-01-01','uncertain')"); f.db.prepare('UPDATE projects SET root_path=? WHERE id=1').run(join(f.root, 'missing')); expect(await f.refresh()).toEqual(['git_unreadable']); expect(f.db.prepare('SELECT commit_hash FROM progress_commits').all()).toEqual([{ commit_hash: 'existing' }]); f.db.close();
  });
});

describe('clean working tree evidence', () => {
  async function scenario(dirty: 'none' | 'tracked' | 'untracked' | 'worktree') {
    const root = mkdtempSync(join(tmpdir(), 'evidence-clean-')); const now = new Date(); const at = new Date(Math.floor(now.getTime() / 1000) * 1000).toISOString();
    const git = (...args: string[]) => execFileSync('git', args, { cwd: root, env: { ...process.env, GIT_AUTHOR_NAME: 'Fixture', GIT_AUTHOR_EMAIL: 'fixture@example.invalid', GIT_COMMITTER_NAME: 'Fixture', GIT_COMMITTER_EMAIL: 'fixture@example.invalid', GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at }, encoding: 'utf8' }).trim();
    git('init'); writeFileSync(join(root, 'file.txt'), 'one'); git('add', 'file.txt'); git('commit', '-m', 'fixture subject');
    if (dirty === 'tracked') writeFileSync(join(root, 'file.txt'), 'two');
    if (dirty === 'untracked') writeFileSync(join(root, 'scratch.txt'), 'x');
    const db = openDb(':memory:');
    db.prepare("INSERT INTO projects (id,name,root_path,tracking_status,created_at) VALUES (1,'fixture',?,'active','t')").run(root);
    if (dirty === 'worktree') {
      const linked = join(root, '..', `${root.split('/').at(-1)}-linked`); git('worktree', 'add', '-q', linked, '-b', 'side');
      writeFileSync(join(linked, 'file.txt'), 'changed in the linked worktree');
      db.prepare("INSERT INTO project_worktrees (path,project_id,first_seen_at) VALUES (?,1,'t')").run(linked);
    }
    db.exec("INSERT INTO sessions (id,project_id,agent_name,model,start_time,source_log_ref) VALUES (1,1,'codex-cli','m','t','codex-cli://fixture'); INSERT INTO progress_items (id,project_id,title,grouping,auto_status,created_at,updated_at) VALUES (1,1,'fixture','user','in_progress','t','t')");
    const origin = createHash('sha256').update('fixture\0turn').digest('hex');
    const late = new Date(Date.parse(at) + 1000).toISOString();
    db.prepare("INSERT INTO progress_turns (id,session_id,turn_key,started_at,ended_at,reply_text,text_state,finished,branch,commit_attempts_json,edit_state,test_runs_json,code_edited_at,code_edited_known_at,origin_key,is_work) VALUES (1,1,'turn',?,?, 'finished','ok',1,'main',?,'possible',?,?,NULL,?,1)").run(at, at, JSON.stringify([{ subject: 'fixture subject', at }]), JSON.stringify([{ command_hash: 'test', outcome: 'passed', ended_at: at }]), late, origin);
    db.exec("INSERT INTO progress_item_turns (turn_id,item_id,assigned_by) VALUES (1,1,'user')");
    expect(await refreshProgressEvidence(db, 1, new Date(now.getTime() + 5000))).toEqual([]);
    const result = { item: db.prepare('SELECT auto_status FROM progress_items').get(), clean: (db.prepare('SELECT progress_tree_clean_at AS c FROM projects').get() as { c: string | null }).c }; db.close(); return result;
  }
  it('treats a guessed edit as no change once tracked files are clean', async () => {
    const result = await scenario('none');
    expect(result.item).toEqual({ auto_status: 'done' }); expect(result.clean).toEqual(expect.any(String));
  });
  it('ignores untracked files but not modified tracked files', async () => {
    expect((await scenario('untracked')).item).toEqual({ auto_status: 'done' });
    const dirty = await scenario('tracked');
    expect(dirty.item).toEqual({ auto_status: 'needs_confirmation' }); expect(dirty.clean).toBeNull();
  });
  it('does not clear a guessed edit when a linked worktree has uncommitted changes', async () => {
    const dirty = await scenario('worktree');
    expect(dirty.item).toEqual({ auto_status: 'needs_confirmation' }); expect(dirty.clean).toBeNull();
  });
});
