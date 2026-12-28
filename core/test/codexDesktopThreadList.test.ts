import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../src/db/index.js';
import { createServer } from '../src/server.js';
import { listCodexDesktopThreads } from '../src/services/codexDesktopThreadList.js';
import { listenOnLoopback } from './support/listenOnLoopback.js';

const uuid = (n: number) => `aaaaaaaa-aaaa-4aaa-8aaa-${String(n).padStart(12, '0')}`;
let base: string;

beforeEach(() => { base = mkdtempSync(join(tmpdir(), 'codex-list-')); });
afterEach(() => { rmSync(base, { recursive: true, force: true }); });

type Row = Partial<{
  id: string; cwd: string; title: string; archived: number; source: string;
  thread_source: string; originator: string; updated_at: number; file: 'jsonl' | 'zst' | 'none' | 'outside';
}>;

function home(name: string, rows: Row[], names: Array<[string, string]> = []) {
  const root = join(base, name);
  mkdirSync(join(root, 'sessions'), { recursive: true });
  const db = new Database(join(root, 'state_5.sqlite'));
  db.exec('CREATE TABLE threads (id TEXT, rollout_path TEXT, cwd TEXT, title TEXT, archived INTEGER, source TEXT, thread_source TEXT, originator TEXT, updated_at INTEGER)');
  for (const row of rows) {
    const id = row.id ?? uuid(1);
    const file = row.file ?? 'jsonl';
    const path = join(file === 'outside' ? base : join(root, 'sessions'), `rollout-${id}.jsonl`);
    if (file === 'jsonl' || file === 'outside') writeFileSync(path, '{}\n');
    if (file === 'zst') writeFileSync(`${path}.zst`, 'x');
    db.prepare('INSERT INTO threads VALUES (?,?,?,?,?,?,?,?,?)').run(
      id, path, row.cwd ?? '/work/alpha', row.title ?? 'stored title', row.archived ?? 0,
      row.source ?? 'vscode', row.thread_source ?? 'user', row.originator ?? 'Codex Desktop', row.updated_at ?? 100);
  }
  db.close();
  writeFileSync(join(root, 'session_index.jsonl'),
    names.map(([id, thread_name]) => JSON.stringify({ id, thread_name })).join('\n') + '\n');
  return root;
}

const list = (roots: string[], registered: string[] = []) => listCodexDesktopThreads(roots, registered, { home: '/Users/me' });

describe('listCodexDesktopThreads', () => {
  it('lists only unarchived, unregistered, user-started Desktop tasks with a plain session file', () => {
    const root = home('h', [
      { id: uuid(1) },
      { id: uuid(2), archived: 1 },
      { id: uuid(3), originator: 'Claude Code' },
      { id: uuid(4), originator: 'codex_exec', source: 'exec' },
      { id: uuid(5), thread_source: 'subagent' },
      { id: uuid(6), file: 'zst' },
      { id: uuid(7), file: 'none' },
      { id: uuid(8), file: 'outside' },
      { id: uuid(9) },
      { id: 'NOT-A-UUID' },
    ]);
    const result = list([root], [uuid(9)]);
    expect(result.available).toBe(true);
    expect(result.candidates.map((c) => c.thread_id)).toEqual([uuid(1)]);
  });

  it('prefers the latest session index name, else the first stored title line', () => {
    const root = home('h', [
      { id: uuid(1), title: 'old' },
      { id: uuid(2), title: '\n\nfirst\tline\nsecond', updated_at: 90 },
      { id: uuid(3), title: '字'.repeat(200), updated_at: 80 },
      { id: uuid(4), title: '  ', updated_at: 70 },
      { id: uuid(5), title: 'token=supersecretvalue123', updated_at: 60 },
    ], [[uuid(1), 'earlier name'], [uuid(1), 'latest name']]);
    const titles = list([root]).candidates.map((c) => c.title);
    expect(titles[0]).toBe('latest name');
    expect(titles[1]).toBe('first line');
    expect([...titles[2]!]).toHaveLength(80);
    expect(titles[3]).toBe(uuid(4).slice(0, 8));
    expect(titles[4]).not.toContain('supersecretvalue123');
  });

  it('groups by project A to Z, newest first, folding worktrees and Codex chat folders', () => {
    const root = home('h', [
      { id: uuid(1), cwd: '/work/beta', updated_at: 5 },
      { id: uuid(2), cwd: '/work/alpha/.claude/worktrees/x-1', updated_at: 1 },
      { id: uuid(3), cwd: '/work/alpha', updated_at: 9 },
      { id: uuid(4), cwd: '/Users/me/Documents/Codex/2026-12-01/chat', updated_at: 3 },
    ]);
    expect(list([root]).candidates.map((c) => [c.project, c.thread_id])).toEqual([
      ['alpha', uuid(3)], ['alpha', uuid(2)], ['beta', uuid(1)], ['Codex 聊天', uuid(4)],
    ].sort((a, b) => a[0]!.localeCompare(b[0]!)));
  });

  it('skips an unreadable root and reports unavailable only when none can be read', () => {
    const root = home('h', [{ id: uuid(1) }]);
    const broken = join(base, 'broken');
    mkdirSync(broken);
    writeFileSync(join(broken, 'state_5.sqlite'), 'not a database');
    expect(list([broken, root]).candidates).toHaveLength(1);
    expect(list([broken, join(base, 'missing')])).toEqual({ available: false, candidates: [] });
    expect(list([])).toEqual({ available: false, candidates: [] });
  });
});

describe('GET /api/codex/desktop-resume/candidates', () => {
  it('returns the list from the configured roots', async () => {
    const root = home('h', [{ id: uuid(1) }]);
    const db = openDb(':memory:');
    const server = await listenOnLoopback(createServer(db, { dbPath: ':memory:', resolveCodexResumeRoots: () => [root] }));
    try {
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('listen failed');
      const res = await fetch(`http://127.0.0.1:${address.port}/api/codex/desktop-resume/candidates`, { headers: { origin: 'tauri://localhost' } });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({
        ok: true, available: true, candidates: [{ thread_id: uuid(1), title: 'stored title', project: 'alpha' }],
      });
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      db.close();
    }
  });
});
