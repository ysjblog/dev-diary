import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { openDb, type DB } from '../src/db/index.js';
import { createCliLogScanProvider, escapeClaudeProjectPath } from '../src/services/cliLogParser.js';
import { discoverProjectsFromRoots } from '../src/services/projectDiscovery.js';
import { getProjectList } from '../src/services/projects.js';
import { getGitStatusSnapshot } from '../src/services/gitStatus.js';
import { createConfiguredScanProvider, runManualScan, type ScanProvider } from '../src/services/scans.js';

const TODAY = '2026-06-28';
const temps: string[] = [];

function tempDir(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'devdiary-worktree-')));
  temps.push(dir);
  return dir;
}

function git(cwd: string, args: string[]): void {
  execFileSync('git', ['-c', 'user.name=DevDiary Test', '-c', 'user.email=test@example.invalid', ...args], { cwd, stdio: 'ignore' });
}

/** <root>/main is a repository; <root>/wt-group/feature-x is its linked worktree. */
function fixture() {
  const root = tempDir();
  const main = join(root, 'main');
  mkdirSync(main);
  git(main, ['init', '-b', 'main']);
  writeFileSync(join(main, 'README.md'), '# main\n');
  git(main, ['add', 'README.md']);
  git(main, ['commit', '-m', 'init']);
  mkdirSync(join(root, 'wt-group'));
  const worktree = join(root, 'wt-group', 'feature-x');
  git(main, ['worktree', 'add', worktree, '-b', 'feature-x']);
  return { root, main, worktree };
}

function writeJsonl(dir: string, rows: unknown[]): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `session-${temps.length}-${rows.length}.jsonl`), rows.map((row) => JSON.stringify(row)).join('\n'));
}

afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

describe('linked git worktrees', () => {
  it('are not discovered as projects, while the main repository and ordinary folders still are', () => {
    const { root, main } = fixture();
    mkdirSync(join(root, 'plain'));
    writeFileSync(join(root, 'plain', 'README.md'), 'plain\n');
    const db = openDb(':memory:');

    discoverProjectsFromRoots(db, [root]);

    expect(getProjectList(db).map((p) => p.root_path).sort()).toEqual([main, join(root, 'plain')].sort());
    db.close();
  });

  it('that were already tracked are hidden from the list without deleting their row', () => {
    const { root, worktree } = fixture();
    const db = openDb(':memory:');
    db.prepare(`INSERT INTO projects (name, root_path, tracking_status, created_at) VALUES ('feature-x', ?, 'active', ?)`)
      .run(worktree, `${TODAY}T00:00:00Z`);

    discoverProjectsFromRoots(db, [root]);

    expect(getProjectList(db).map((p) => p.root_path)).not.toContain(worktree);
    expect(db.prepare(`SELECT COUNT(*) AS c FROM projects WHERE root_path = ?`).get(worktree)).toEqual({ c: 1 });
    db.close();
  });

  it('count their Claude and Codex sessions toward the main repository', () => {
    const { main, worktree } = fixture();
    const home = tempDir();
    writeJsonl(join(home, '.claude', 'projects', escapeClaudeProjectPath(worktree)), [{
      type: 'assistant', timestamp: `${TODAY}T09:00:00.000Z`, cwd: worktree, sessionId: 'claude-in-worktree',
      message: { model: 'claude-opus-4-1', usage: { input_tokens: 10, output_tokens: 5 } },
    }]);
    writeJsonl(join(home, '.codex', 'sessions'), [
      { type: 'session_meta', timestamp: `${TODAY}T10:00:00.000Z`, payload: { id: 'codex-in-worktree', cwd: worktree } },
      { type: 'event_msg', timestamp: `${TODAY}T10:01:00.000Z`, payload: { info: { total_token_usage: { input_tokens: 20, output_tokens: 5 } } } },
    ]);

    const provider = createCliLogScanProvider({ homeDir: home });
    const scanned = provider.scanProject({ id: 1, name: 'main', root_path: main, ignored: false, scan_paused: false }, TODAY);

    expect(scanned.sessions.map((s) => s.source_log_ref).sort()).toEqual([
      'claude-code://claude-in-worktree',
      'codex-cli://codex-in-worktree',
    ]);
  });
});

function claudeRow(cwd: string, sessionId: string) {
  return {
    type: 'assistant', timestamp: `${TODAY}T09:00:00.000Z`, cwd, sessionId,
    message: { model: 'claude-opus-4-1', usage: { input_tokens: 10, output_tokens: 5 } },
  };
}

function claudeDir(home: string, cwd: string): string {
  return join(home, '.claude', 'projects', escapeClaudeProjectPath(cwd));
}

async function scanAll(db: DB, root: string, home: string): Promise<void> {
  const provider: ScanProvider = createCliLogScanProvider({ homeDir: home });
  await runManualScan(db, { scope: 'global', today: TODAY, provider, projectRoots: [root] });
}

const refs = (db: DB, root: string) => (db.prepare(
  `SELECT s.source_log_ref AS ref FROM sessions s JOIN projects p ON p.id = s.project_id WHERE p.root_path = ? ORDER BY ref`,
).all(root) as Array<{ ref: string }>).map((row) => row.ref);

describe('worktree activity', () => {
  it('stays with the main repository after an observed worktree is removed', async () => {
    const { root, main, worktree } = fixture();
    const home = tempDir();
    const db = openDb(':memory:');
    await scanAll(db, root, home);

    git(main, ['worktree', 'remove', '--force', worktree]);
    writeJsonl(claudeDir(home, worktree), [claudeRow(worktree, 'after-removal')]);
    await scanAll(db, root, home);

    expect(refs(db, main)).toEqual(['claude-code://after-removal']);
    db.close();
  });

  it('includes .claude/worktrees sessions even when the worktree was never observed', () => {
    const { main } = fixture();
    const home = tempDir();
    const gone = join(main, '.claude', 'worktrees', 'gone');
    writeJsonl(claudeDir(home, gone), [claudeRow(gone, 'never-observed')]);

    const scanned = createCliLogScanProvider({ homeDir: home })
      .scanProject({ id: 1, name: 'main', root_path: main, ignored: false, scan_paused: false }, TODAY);

    expect(scanned.sessions.map((s) => s.source_log_ref)).toEqual(['claude-code://never-observed']);
  });
});

describe('Claude Code folder names on disk', () => {
  // Literal names, not the parser's own encoder, so a wrong encoder cannot agree with itself.
  const ids = (root: string, folders: Array<[folder: string, cwd: string, id: string]>) => {
    const home = tempDir();
    for (const [folder, cwd, id] of folders) writeJsonl(join(home, '.claude', 'projects', folder), [claudeRow(cwd, id)]);
    return createCliLogScanProvider({ homeDir: home })
      .scanProject({ id: 1, name: 'x', root_path: root, ignored: false, scan_paused: false }, TODAY)
      .sessions.map((s) => s.source_log_ref).sort();
  };

  it('finds worktree sessions, where Claude writes "/.claude" as "--claude"', () => {
    expect(ids('/x/My_app log', [['-x-My-app-log--claude-worktrees-calm-fox-1', '/x/My_app log/.claude/worktrees/calm-fox-1', 'wt']]))
      .toEqual(['claude-code://wt']);
  });

  it('finds a project whose own path contains a dot, under current and older names, once each', () => {
    expect(ids('/x/site.v2_a', [
      ['-x-site-v2-a', '/x/site.v2_a', 'current'],
      ['-x-site.v2-a', '/x/site.v2_a', 'dot-kept'],
      ['-x-site.v2_a', '/x/site.v2_a', 'underscore-kept'],
    ])).toEqual(['claude-code://current', 'claude-code://dot-kept', 'claude-code://underscore-kept']);
  });

  it('does not take sessions from a different path that shares the folder name', () => {
    expect(ids('/x/site.v2', [['-x-site-v2', '/x/site-v2', 'other']])).toEqual([]);
  });
});

describe('existing worktree records', () => {
  function seedRows() {
    const { root, main, worktree } = fixture();
    const db = openDb(':memory:');
    const insert = db.prepare(`INSERT INTO projects (id, name, root_path, tracking_status, created_at) VALUES (?, ?, ?, 'active', '${TODAY}T00:00:00Z')`);
    insert.run(1, 'main', main);
    insert.run(2, 'feature-x', worktree);
    db.exec(`
      INSERT INTO sessions (project_id, agent_name, model, start_time, token_total, source_log_ref) VALUES
        (1, 'codex-cli', 'm', '${TODAY}T01:00:00Z', 100, 'a'), (2, 'codex-cli', 'm', '${TODAY}T02:00:00Z', 7, 'b');
      INSERT INTO token_usage (date, project_id, agent_name, model, token_total) VALUES
        ('${TODAY}', 1, 'codex-cli', 'm', 100), ('${TODAY}', 2, 'codex-cli', 'm', 7);
      INSERT INTO kanban_cards (project_id, title, status, created_at, updated_at) VALUES
        (1, 'same', 'todo', 'x', 'x'), (2, 'same', 'todo', 'x', 'x'), (2, 'only-here', 'todo', 'x', 'x');
      INSERT INTO comments (project_id, content, created_at, updated_at) VALUES (2, 'note', 'x', 'x');
      INSERT INTO project_daily_diaries (project_id, date, markdown, status, created_at, updated_at) VALUES
        (1, '${TODAY}', 'main diary', 'confirmed', 'x', 'x'), (2, '${TODAY}', 'wt diary', 'ai_generated', 'x', 'x'),
        (2, '2026-06-01', 'older', 'ai_generated', 'x', 'x');
      INSERT INTO project_summaries (project_id, markdown_ai) VALUES (2, 'wt summary');
      INSERT INTO progress_items (id, project_id, title, openspec_change_id, grouping, auto_status, user_status, created_at, updated_at) VALUES
        (10, 1, 'main item', 'change', 'user', 'in_progress', 'done', 'x', 'x'),
        (11, 2, 'worktree item', 'change', 'user', 'in_progress', 'not_started', 'x', 'x'),
        (12, 2, 'other item', NULL, 'user', 'in_progress', NULL, 'x', 'x');
      INSERT INTO progress_turns (id, session_id, turn_key, started_at, text_state, finished, edit_state, origin_key, is_work) VALUES
        (10, 1, '1', 'x', 'ok', 1, 'known', 'main-turn', 1), (11, 2, '1', 'x', 'ok', 1, 'known', 'wt-turn', 1);
      INSERT INTO progress_item_turns (turn_id, item_id, assigned_by) VALUES (11, 11, 'user');
      INSERT INTO progress_item_events (item_id, action, created_at) VALUES (11, 'confirm', 'x');
      INSERT INTO progress_commits (project_id, commit_hash, subject, committed_at, turn_id, certainty, files_json, authored_at) VALUES
        (1, 'same', 'same', 'old', 10, 'certain', NULL, NULL), (2, 'same', 'same', 'old', 11, 'certain', '["f"]', 'a'),
        (2, 'old', 'old', 'old', 11, 'certain', NULL, NULL);
    `);
    return { root, db };
  }

  it('move to the main project exactly once, keeping conflicting content on the hidden row', () => {
    const { root, db } = seedRows();

    discoverProjectsFromRoots(db, [root]);
    discoverProjectsFromRoots(db, [root]);

    const all = (sql: string) => db.prepare(sql).all();
    expect(all(`SELECT project_id, COUNT(*) AS c, SUM(token_total) AS t FROM sessions GROUP BY 1`)).toEqual([{ project_id: 1, c: 2, t: 107 }]);
    expect(all(`SELECT project_id, token_total FROM token_usage`)).toEqual([{ project_id: 1, token_total: 107 }]);
    expect(all(`SELECT project_id, title FROM kanban_cards ORDER BY id`)).toEqual([
      { project_id: 1, title: 'same' }, { project_id: 2, title: 'same' }, { project_id: 2, title: 'only-here' },
    ]);
    expect(all(`SELECT project_id FROM comments`)).toEqual([{ project_id: 1 }]);
    expect(all(`SELECT id, project_id, user_status, merged_into_id FROM progress_items ORDER BY id`)).toEqual([
      { id: 10, project_id: 1, user_status: 'done', merged_into_id: null },
      { id: 11, project_id: 1, user_status: 'not_started', merged_into_id: 10 },
      { id: 12, project_id: 1, user_status: null, merged_into_id: null },
    ]);
    expect(all(`SELECT item_id FROM progress_item_turns`)).toEqual([{ item_id: 10 }]);
    expect(all(`SELECT item_id FROM progress_item_events`)).toEqual([{ item_id: 10 }]);
    expect(all(`SELECT project_id, commit_hash, turn_id, certainty FROM progress_commits ORDER BY commit_hash`)).toEqual([
      { project_id: 1, commit_hash: 'old', turn_id: 11, certainty: 'certain' },
      { project_id: 1, commit_hash: 'same', turn_id: null, certainty: 'uncertain' },
    ]);
    expect(all(`SELECT commit_hash, files_json, authored_at FROM progress_commits ORDER BY commit_hash`)).toEqual([
      { commit_hash: 'old', files_json: null, authored_at: null },
      { commit_hash: 'same', files_json: '["f"]', authored_at: 'a' },
    ]);
    expect(all(`SELECT project_id, markdown FROM project_daily_diaries ORDER BY markdown`)).toEqual([
      { project_id: 1, markdown: 'main diary' }, { project_id: 1, markdown: 'older' }, { project_id: 2, markdown: 'wt diary' },
    ]);
    expect(all(`SELECT project_id FROM project_summaries`)).toEqual([{ project_id: 1 }]);
    expect(all(`SELECT COUNT(*) AS c FROM projects`)).toEqual([{ c: 2 }]);
    db.close();
  });
});

describe('main project git snapshot', () => {
  it('shows unmerged commits and uncommitted files from linked worktrees', () => {
    const { main, worktree } = fixture();
    writeFileSync(join(worktree, 'feature.txt'), 'x\n');
    git(worktree, ['add', 'feature.txt']);
    git(worktree, ['commit', '-m', 'only on feature-x']);
    writeFileSync(join(worktree, 'draft.txt'), 'y\n');

    const snapshot = getGitStatusSnapshot({ project_id: 1, root_path: main });

    expect(snapshot.recent_commits.map((c) => c.title)).toContain('only on feature-x');
    expect(snapshot.linked_worktrees.find((w) => w.path === worktree)?.working_tree_status).toBe('1 untracked');
    expect(snapshot.working_tree_status).toBe('clean');
  });
});
