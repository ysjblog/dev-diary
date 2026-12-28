import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDb, type DB } from '../src/db/index.js';
import { seedDatabase } from '../src/db/seed.js';
import { createServer } from '../src/server.js';
import {
  ScanNotFoundError,
  createConfiguredScanProvider,
  runManualScan,
  type ScanProvider,
} from '../src/services/scans.js';
import { createSqliteFileScanCache } from '../src/services/logFileScanCache.js';
import { getProjectDetail } from '../src/services/projects.js';
import { getSettings, updateSettings } from '../src/services/settings.js';
import { listenOnLoopback } from './support/listenOnLoopback.js';

const TODAY = '2026-06-28';
const roots: string[] = [];

function freshDb(): DB {
  const db = openDb(':memory:');
  seedDatabase(db, { today: TODAY, days: 15, seed: 1337 });
  return db;
}

function mockScanProvider(): ScanProvider {
  return createConfiguredScanProvider({ DEVDIARY_SCAN_PROVIDER: 'mock' });
}

function runtime() {
  return { activeDbPath: ':memory:', projectRoots: [] };
}

function counts(db: DB, projectId: number) {
  return {
    sessions: (db.prepare(`SELECT COUNT(*) AS c FROM sessions WHERE project_id = ?`).get(projectId) as { c: number }).c,
    tokens: (db.prepare(`SELECT COALESCE(SUM(token_total),0) AS t FROM token_usage WHERE project_id = ?`).get(projectId) as { t: number }).t,
    kanban: (db.prepare(`SELECT COUNT(*) AS c FROM kanban_cards WHERE project_id = ?`).get(projectId) as { c: number }).c,
  };
}

function tempRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'devdiary-scan-'));
  roots.push(root);
  return root;
}

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
}

function initRepoProject(db: DB): string {
  const root = tempRoot();
  const repo = join(root, 'repo');
  mkdirSync(repo, { recursive: true });
  git(repo, ['init', '-b', 'main']);
  writeFileSync(join(repo, 'README.md'), '# Demo\n');
  git(repo, ['add', 'README.md']);
  git(repo, ['-c', 'user.name=DevDiary Test', '-c', 'user.email=test@example.invalid', 'commit', '-m', 'Initial commit']);
  db.prepare(`UPDATE projects SET root_path = ?, git_repo_detected = 1, git_branch = 'main' WHERE id = 1`).run(repo);
  return repo;
}

afterEach(() => {
  while (roots.length) {
    const root = roots.pop();
    if (root) rmSync(root, { recursive: true, force: true });
  }
});

describe('Scan Now / project rescan', () => {
  let db: DB;

  beforeEach(() => {
    db = freshDb();
  });

  describe('function 邏輯', () => {
    it('seed creates no legacy cards and refuses to replace existing projects', () => {
      expect(db.prepare('SELECT * FROM kanban_cards').all()).toEqual([]);
      db.prepare("INSERT INTO kanban_cards (project_id, title, status, created_at, updated_at) VALUES (1, 'legacy', 'todo', 'old', 'old')").run();
      const before = db.prepare('SELECT * FROM kanban_cards').all();
      expect(() => seedDatabase(db, { today: TODAY })).toThrow('seedDatabase requires an empty projects table');
      expect(db.prepare('SELECT * FROM kanban_cards').all()).toEqual(before);
    });
    it('global scan 第一次新增 deterministic records，第二次不新增 duplicate', () => {
      db.prepare("INSERT INTO kanban_cards (project_id, title, status, created_at, updated_at) VALUES (1, 'Legacy card', 'done', 'old', 'old')").run();
      const before = counts(db, 1);
      const legacy = db.prepare("SELECT * FROM kanban_cards ORDER BY id").all();

      const provider = mockScanProvider();
      const first = runManualScan(db, { scope: 'global', today: TODAY, provider });
      const afterFirst = counts(db, 1);

      expect(first.status).toBe('success');
      expect(first.inserted_sessions).toBeGreaterThan(0);
      expect(afterFirst.sessions).toBeGreaterThan(before.sessions);

      const second = runManualScan(db, { scope: 'global', today: TODAY, provider });
      const afterSecond = counts(db, 1);

      expect(second.status).toBe('success');
      expect(db.prepare('SELECT * FROM kanban_cards ORDER BY id').all()).toEqual(legacy);
      for (const result of [first, second]) {
        expect(result).not.toHaveProperty('inserted_kanban_cards');
        expect(result).not.toHaveProperty('updated_kanban_cards');
        expect(result).not.toHaveProperty('ai_sync');
      }
      expect(second.inserted_sessions).toBe(0);
      expect(afterSecond).toEqual(afterFirst);
    });

    it('scan-derived summary 不會改寫 scheduler 專屬的 global daily_logs projection', () => {
      const before = db
        .prepare(`SELECT global_summary_ai, global_summary_user, per_project_summary, fallback_report, summary_status FROM daily_logs WHERE date = ?`)
        .get(TODAY);

      const result = runManualScan(db, { scope: 'global', today: TODAY, provider: mockScanProvider() });

      const after = db
        .prepare(`SELECT global_summary_ai, global_summary_user, per_project_summary, fallback_report, summary_status FROM daily_logs WHERE date = ?`)
        .get(TODAY);
      expect(result.status).toBe('success');
      expect(result.updated_daily_logs).toBe(0);
      expect(after).toEqual(before);
    });

    it('project rescan 只影響 selected project', () => {
      const p1Before = counts(db, 1);
      const p2Before = counts(db, 2);
      const p3Before = counts(db, 3);

      const result = runManualScan(db, { scope: 'project', projectId: 2, today: TODAY, provider: mockScanProvider() });

      expect(result.status).toBe('success');
      expect(result.scanned_projects).toEqual([2]);
      expect(counts(db, 1)).toEqual(p1Before);
      expect(counts(db, 3)).toEqual(p3Before);
      expect(counts(db, 2).sessions).toBeGreaterThan(p2Before.sessions);
      expect(counts(db, 2).tokens).toBeGreaterThan(p2Before.tokens);
    });

    it('ignored / scan_paused project 不會被掃描', () => {
      db.prepare(`UPDATE projects SET scan_paused = 1 WHERE id = 2`).run();
      db.prepare(`UPDATE projects SET ignored = 1 WHERE id = 3`).run();
      const p2Before = counts(db, 2);
      const p3Before = counts(db, 3);

      const result = runManualScan(db, { scope: 'global', today: TODAY, provider: mockScanProvider() });

      expect(result.status).toBe('success');
      expect(result.scanned_projects).not.toContain(2);
      expect(result.scanned_projects).not.toContain(3);
      expect(result.skipped_projects).toEqual(
        expect.arrayContaining([
          { project_id: 2, reason: 'scan_paused' },
          { project_id: 3, reason: 'ignored' },
        ]),
      );
      expect(counts(db, 2)).toEqual(p2Before);
      expect(counts(db, 3)).toEqual(p3Before);
    });

    it('scanner failure 不會留下 partial writes', () => {
      const before = [1, 2, 3].map((id) => counts(db, id));
      const failingProvider: ScanProvider = {
        scanProject(project) {
          if (project.id === 2) throw new Error('mock scanner failed');
          return {
            sessions: [
              {
                agent_name: 'codex-cli',
                model: 'gpt-5-codex',
                start_time: `${TODAY}T21:00:00Z`,
                end_time: `${TODAY}T21:12:00Z`,
                token_total: 1234,
                token_input: 600,
                token_cached: 100,
                token_output: 400,
                token_reasoning: 134,
                source_log_ref: `test-failure://p${project.id}/${TODAY}`,
                command: 'scan',
                duration: 720,
                status: 'completed',
                summary: 'This write should roll back if any project fails.',
              },
            ],
            daily_summary: 'Should not persist on failed global scan.',
          };
        },
      };

      const result = runManualScan(db, { scope: 'global', today: TODAY, provider: failingProvider });

      expect(result.status).toBe('failed');
      expect(result.error_message).toContain('mock scanner failed');
      expect([1, 2, 3].map((id) => counts(db, id))).toEqual(before);
    });

    describe('掃描讀檔期間不佔住資料庫', () => {
      // Observed 2026-12-23: one transaction covered reading every log and document, held the write lock for
      // ~76 s, and every quota-resume check in that time failed with "database is locked".
      const wrap = (onScan: (projectId: number, call: number) => void): ScanProvider => {
        const inner = mockScanProvider();
        let call = 0;
        return { scanProject(project, today) { onScan(project.id, ++call); return inner.scanProject(project, today); } };
      };
      let fileDb: DB;
      let other: DB;
      const otherWrites = () => other.prepare(`UPDATE claude_resume_state SET updated_at_ms = updated_at_ms + 1 WHERE id = 1`).run();

      beforeEach(() => {
        const path = join(tempRoot(), 'scan.sqlite');
        fileDb = openDb(path);
        seedDatabase(fileDb, { today: TODAY, days: 15, seed: 1337 });
        other = openDb(path);
        // A lock must show up at once instead of being waited out.
        fileDb.pragma('busy_timeout = 0');
        other.pragma('busy_timeout = 0');
      });
      afterEach(() => { other.close(); fileDb.close(); });

      it('第二個專案起，其他程序仍可寫入', () => {
        let calls = 0;
        const errors: string[] = [];
        const provider = wrap((_id, call) => {
          calls = call;
          if (call === 1) return;
          try { otherWrites(); } catch (err) { errors.push((err as { code: string }).code); }
        });
        const result = runManualScan(fileDb, { scope: 'global', today: TODAY, provider });
        expect(calls).toBeGreaterThan(1);
        expect(errors).toEqual([]);
        expect(result.status).toBe('success');
      });

      it('讀檔時別的程序剛好寫入，掃描不會因此失敗', () => {
        initRepoProject(fileDb);
        const provider = wrap((_id, call) => { if (call === 1) otherWrites(); });
        const result = runManualScan(fileDb, { scope: 'global', today: TODAY, provider, projectDocFilenames: ['README.md'] });
        expect(result).toMatchObject({ status: 'success', error_message: null });
        expect(result.inserted_sessions).toBe(result.scanned_projects.length);
        expect(fileDb.prepare(`SELECT content FROM project_docs WHERE project_id = 1 AND name = 'README.md'`).get()).toEqual({ content: '# Demo\n' });
      });

      it('讀檔期間被隱藏、刪除或換路徑的專案不寫入', () => {
        const before = [1, 2, 3].map((id) => counts(fileDb, id));
        const gone = Number(fileDb.prepare(`INSERT INTO projects (name, root_path, tracking_status, created_at) VALUES ('gone', '/tmp/devdiary-gone', 'active', ?)`).run(TODAY).lastInsertRowid);
        const provider = wrap((_id, call) => {
          if (call !== 1) return;
          other.prepare(`UPDATE projects SET ignored = 1 WHERE id = 1`).run();
          other.prepare(`UPDATE projects SET root_path = '/tmp/devdiary-moved' WHERE id = 2`).run();
          other.prepare(`DELETE FROM projects WHERE id = ?`).run(gone);
        });
        const result = runManualScan(fileDb, { scope: 'global', today: TODAY, provider });
        expect(result.status).toBe('success');
        expect(result.skipped_projects).toContainEqual({ project_id: 1, reason: 'ignored' });
        for (const id of [1, 2, gone]) expect(result.scanned_projects).not.toContain(id);
        expect(result.scanned_projects).toContain(3);
        expect(counts(fileDb, 1)).toEqual(before[0]);
        expect(counts(fileDb, 2)).toEqual(before[1]);
        expect(counts(fileDb, 3).sessions).toBe(before[2]!.sessions + 1);
      });

      it('解析快取寫不進去時只是下次重讀，不讓掃描失敗', () => {
        const cache = createSqliteFileScanCache(fileDb);
        other.exec('BEGIN IMMEDIATE');
        try { expect(() => cache.set('codex-cli', '/x.jsonl', 1, { a: 1 })).not.toThrow(); } finally { other.exec('ROLLBACK'); }
        expect(cache.get('codex-cli', '/x.jsonl', 1)).toBeUndefined();
        cache.set('codex-cli', '/x.jsonl', 1, { a: 1 });
        expect(cache.get('codex-cli', '/x.jsonl', 1)).toEqual({ payload: { a: 1 } });
      });
    });

    it('invalid selected project throws not found before writes', () => {
      expect(() => runManualScan(db, { scope: 'project', projectId: 9999, today: TODAY })).toThrow(ScanNotFoundError);
    });

    it('scan path 不寫 project folder、不執行 shell', () => {
      const repo = initRepoProject(db);
      const beforeFiles = readdirSync(repo).sort();
      const beforeHead = readFileSync(join(repo, '.git', 'HEAD'), 'utf8');
      const beforeStatus = git(repo, ['status', '--porcelain=v1']);

      const result = runManualScan(db, { scope: 'project', projectId: 1, today: TODAY, provider: mockScanProvider() });

      expect(result.status).toBe('success');
      expect(readdirSync(repo).sort()).toEqual(beforeFiles);
      expect(readFileSync(join(repo, '.git', 'HEAD'), 'utf8')).toBe(beforeHead);
      expect(git(repo, ['status', '--porcelain=v1'])).toBe(beforeStatus);
    });

    it('scan 會依 settings allowlist 讀取 project docs，但拒絕跳出 project root 的路徑', () => {
      const repo = initRepoProject(db);
      mkdirSync(join(repo, 'docs', 'specs'), { recursive: true });
      writeFileSync(join(repo, 'docs', 'specs', 'MASTER.md'), '# MASTER\n\nSystem of record.\n');
      writeFileSync(join(repo, 'docs', 'notes.md'), '# Notes\n\nFolder scanned.\n');
      mkdirSync(join(repo, 'docs', '.secret'), { recursive: true });
      writeFileSync(join(repo, 'docs', '.secret', 'hidden.md'), '# Hidden\n');

      const result = runManualScan(db, {
        scope: 'project',
        projectId: 1,
        today: TODAY,
        provider: mockScanProvider(),
        projectDocFilenames: ['docs/specs/MASTER.md', '../secrets.md'],
        projectDocFolders: ['docs', '../private'],
      });
      const detail = getProjectDetail(db, 1, TODAY)!;

      expect(result.status).toBe('success');
      expect(detail.docs.map((doc) => doc.name)).toContain('docs/specs/MASTER.md');
      expect(detail.docs.map((doc) => doc.name)).toContain('docs/notes.md');
      expect(detail.docs.find((doc) => doc.name === 'docs/specs/MASTER.md')?.content).toContain('System of record');
      expect(detail.docs.find((doc) => doc.name === 'docs/notes.md')?.content).toContain('Folder scanned');
      expect(detail.docs.some((doc) => doc.name.includes('secrets'))).toBe(false);
      expect(detail.docs.some((doc) => doc.name.includes('hidden'))).toBe(false);
    });

    it('persistent DB runtime 沒有 matching CLI logs 時不寫 deterministic mock fallback', () => {
      const homeDir = tempRoot();
      const provider = createConfiguredScanProvider({ DEVDIARY_DB: join(homeDir, 'DevDiary.sqlite') }, { homeDir });
      const before = counts(db, 1);

      const result = runManualScan(db, { scope: 'project', projectId: 1, today: TODAY, provider });

      expect(result.status).toBe('success');
      expect(result.inserted_sessions).toBe(0);
      expect(counts(db, 1)).toEqual(before);
    });

    it('in-memory dev runtime 沒有 matching CLI logs 時保留 deterministic mock fallback', () => {
      const homeDir = tempRoot();
      const provider = createConfiguredScanProvider({ DEVDIARY_DB: ':memory:' }, { homeDir });

      const result = runManualScan(db, { scope: 'project', projectId: 1, today: TODAY, provider });

      expect(result.status).toBe('success');
      expect(result.inserted_sessions).toBe(1);
    });

    it('DEVDIARY_SCAN_PROVIDER=mock 可強制使用 deterministic mock provider', () => {
      const homeDir = tempRoot();
      const provider = createConfiguredScanProvider({ DEVDIARY_SCAN_PROVIDER: 'mock', DEVDIARY_DB: join(homeDir, 'DevDiary.sqlite') }, { homeDir });

      const result = runManualScan(db, { scope: 'project', projectId: 1, today: TODAY, provider });

      expect(result.status).toBe('success');
      expect(result.inserted_sessions).toBe(1);
    });

  });

  describe('Mock API', () => {
    it('POST /api/scan 與 /api/projects/:id/scan 回 scan status 與 refreshed snapshots', async () => {
      const app = createServer(db, { scanProvider: mockScanProvider() });
      const server = await listenOnLoopback(app);
      try {
        const address = server.address();
        if (!address || typeof address === 'string') throw new Error('test server failed to listen');
        const base = `http://127.0.0.1:${address.port}`;

        const global = await fetch(`${base}/api/scan?range=24h`, { method: 'POST' });
        expect(global.status).toBe(200);
        const globalBody = (await global.json()) as {
          scan: { status: string; inserted_sessions: number };
          dashboard: { metric: { session_count: number } };
          projects: unknown[];
        };
        expect(globalBody.scan.status).toBe('success');
        expect(globalBody.scan.inserted_sessions).toBeGreaterThan(0);
        expect(globalBody.dashboard.metric.session_count).toBeGreaterThan(0);
        expect(globalBody.projects.length).toBeGreaterThan(0);

        const project = await fetch(`${base}/api/projects/2/scan?range=custom&start=${TODAY}&end=${TODAY}`, { method: 'POST' });
        expect(project.status).toBe(200);
        const projectBody = (await project.json()) as {
          scan: { status: string; scanned_projects: number[] };
          project_detail: { project: { id: number }; range_key: string; start_date: string; end_date: string };
        };
        for (const scan of [globalBody.scan, projectBody.scan]) {
          expect(scan).not.toHaveProperty('inserted_kanban_cards');
          expect(scan).not.toHaveProperty('updated_kanban_cards');
          expect(scan).not.toHaveProperty('ai_sync');
        }
        expect(projectBody.project_detail).not.toHaveProperty('kanban');
        expect(projectBody.scan.status).toBe('success');
        expect(projectBody.scan.scanned_projects).toEqual([2]);
        expect(projectBody.project_detail.project.id).toBe(2);
        expect(projectBody.project_detail.range_key).toBe('custom');
        expect(projectBody.project_detail.start_date).toBe(TODAY);
        expect(projectBody.project_detail.end_date).toBe(TODAY);
      } finally {
        await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
      }
    });

    it('invalid project id / missing selected project 回正確錯誤', async () => {
      const app = createServer(db);
      const server = await listenOnLoopback(app);
      try {
        const address = server.address();
        if (!address || typeof address === 'string') throw new Error('test server failed to listen');
        const base = `http://127.0.0.1:${address.port}`;

        const invalid = await fetch(`${base}/api/projects/nope/scan`, { method: 'POST' });
        expect(invalid.status).toBe(400);

        const missing = await fetch(`${base}/api/projects/9999/scan`, { method: 'POST' });
        expect(missing.status).toBe(404);
        const body = (await missing.json()) as { error: string };
        expect(body.error).toBe('not_found');
        expect(getSettings(db, runtime()).background_scan.running_operations).toEqual([]);
      } finally {
        await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
      }
    });
  });
});
