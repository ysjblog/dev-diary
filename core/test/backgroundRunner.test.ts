import { completeHighlightHistory } from './support/completeHighlightHistory.js';
import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { describe, expect, it, vi } from 'vitest';
import { openBackgroundDb, openDb } from '../src/db/index.js';
import { seedDatabase } from '../src/db/seed.js';
import { backgroundIntervalMs, backgroundStartupDelayMs, formatBackgroundCycleLog, runBackgroundCycle } from '../src/services/backgroundRunner.js';
import { resolveCodexDesktopCliPath, sleepUntilNextBackgroundCycle } from '../src/backgroundRunner.js';
import { AntigravitySessionGate } from '../src/services/antigravitySession.js';
import { createConfiguredScanProvider } from '../src/services/scans.js';
import { getSettings, updateSettings } from '../src/services/settings.js';

const TODAY = '2026-06-30';
const RUN_AT = '2026-06-30T17:00:00.000Z'; // 2026-07-01 01:00 Asia/Taipei.
const RUN_DATE = '2026-07-01';

function freshDb() {
  const db = openDb(':memory:');
  seedDatabase(db, { today: TODAY, days: 3, seed: 7331 });
  completeHighlightHistory(db, '2026-07-01');
  // Same-day tests start with completed yesterday; missing-day recovery is tested separately.
  db.prepare("INSERT INTO daily_scheduler_runs(date,owner_instance_id,lease_expires_at,status,started_at,completed_at) VALUES ('2026-06-29','fixture','2026-06-29T15:00:00Z','success','2026-06-29T15:00:00Z','2026-06-29T15:00:00Z')").run();
  return db;
}

function runtime() {
  return {
    activeDbPath: ':memory:',
    projectRoots: [],
    scanProviderPolicy: { provider: 'mock' as const, fallback: 'mock' as const },
  };
}

function mockScanProvider() {
  return createConfiguredScanProvider({ DEVDIARY_SCAN_PROVIDER: 'mock', DEVDIARY_DB: ':memory:' });
}

describe('Background LaunchAgent runner', () => {
  it('prefers the Codex Desktop bundled CLI over an older configured standalone CLI', () => {
    const root = mkdtempSync(join(tmpdir(), 'devdiary-codex-cli-priority-'));
    const desktop = join(root, 'desktop-codex');
    const configured = join(root, 'configured-codex');
    writeFileSync(desktop, '#!/bin/sh\n');
    writeFileSync(configured, '#!/bin/sh\n');
    chmodSync(desktop, 0o700);
    chmodSync(configured, 0o700);
    expect(resolveCodexDesktopCliPath(configured, desktop, [])).toBe(desktop);
    rmSync(root, { recursive: true, force: true });
  });

  it('does not create or migrate a database before Core has initialized the current schema', () => {
    const root = mkdtempSync(join(tmpdir(), 'devdiary-background-db-gate-'));
    const missing = join(root, 'missing.sqlite');
    expect(() => openBackgroundDb(missing)).toThrow('background_database_requires_core_initialization');
    expect(existsSync(missing)).toBe(false);

    const legacy = join(root, 'legacy.sqlite');
    const legacyDb = new Database(legacy);
    legacyDb.exec('CREATE TABLE schema_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL); INSERT INTO schema_meta VALUES (\'schema_version\', \'7\');');
    legacyDb.close();
    expect(() => openBackgroundDb(legacy)).toThrow('background_database_requires_core_initialization');
    const check = new Database(legacy, { readonly: true });
    expect((check.prepare("SELECT value FROM schema_meta WHERE key='schema_version'").get() as { value: string }).value).toBe('7');
    expect(check.prepare("SELECT 1 FROM schema_meta WHERE key='codex_desktop_resume_migration'").get()).toBeUndefined();
    check.close();
    rmSync(root, { recursive: true, force: true });
  });

  it('opens a database read-write only after Core schema and migration authority are present', () => {
    const root = mkdtempSync(join(tmpdir(), 'devdiary-background-db-ready-'));
    const path = join(root, 'ready.sqlite');
    const coreDb = openDb(path);
    coreDb.close();
    const backgroundDb = openBackgroundDb(path);
    expect(backgroundDb.prepare("SELECT value FROM schema_meta WHERE key='schema_version'").get()).toEqual({ value: '14' });
    backgroundDb.close();
    rmSync(root, { recursive: true, force: true });
  });

  it('requires both relaunch tables; opening a v11 database with Core adds them without bumping the version', () => {
    const root = mkdtempSync(join(tmpdir(), 'devdiary-background-relaunch-tables-'));
    const path = join(root, 'old.sqlite');
    const coreDb = openDb(path);
    coreDb.exec('DROP TABLE claude_desktop_relaunch_runs; DROP TABLE claude_desktop_relaunch_state;');
    coreDb.close();
    expect(() => openBackgroundDb(path)).toThrow('background_database_requires_core_initialization');
    openDb(path).close();
    const reopened = openBackgroundDb(path);
    expect(reopened.prepare("SELECT value FROM schema_meta WHERE key='schema_version'").get()).toEqual({ value: '14' });
    expect(reopened.prepare('SELECT enabled, phase FROM claude_desktop_relaunch_state WHERE id=1').get()).toEqual({ enabled: 1, phase: 'idle' });
    reopened.close();
    rmSync(root, { recursive: true, force: true });
  });

  it('rejects a database that claims schema 9 but still lacks project_summaries.summary_date', () => {
    const root = mkdtempSync(join(tmpdir(), 'devdiary-background-summary-date-fence-'));
    const path = join(root, 'legacy.sqlite');
    const legacy = new Database(path);
    legacy.exec(`CREATE TABLE schema_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      INSERT INTO schema_meta VALUES ('schema_version', '9');
      INSERT INTO schema_meta VALUES ('codex_desktop_resume_migration', 'ready');
      CREATE TABLE project_summaries (project_id INTEGER PRIMARY KEY, markdown_ai TEXT, markdown_user TEXT, ai_updated_at TEXT, user_updated_at TEXT);`);
    legacy.close();
    expect(() => openBackgroundDb(path)).toThrow('background_database_requires_core_initialization');
    rmSync(root, { recursive: true, force: true });
  });

  describe('function 邏輯', () => {
    it('enabled cycle 先 scan 再寫 AI diary', async () => {
      const db = freshDb();
      updateSettings(db, { default_diary_agent: null, daily_scheduler: { enabled: true, run_time_local: '01:00' }, scan_interval_minutes: 5 }, runtime());

      const result = await runBackgroundCycle(db, runtime, {
        now: new Date(RUN_AT),
        scanProvider: mockScanProvider(),
        globalSummaryAgent: async () => ({
          markdown: `## 每日開發重點（${RUN_DATE}）\n- 達成：背景掃描已完成。\n- 阻礙：目前沒有從資料中看到明確阻塞。\n- 下一步：檢查日記。`,
          agent_id: 'fallback',
          fallback_report: null,
        }),
      });

      expect(result.status).toBe('success');
      expect(result.interval_minutes).toBe(5);
      expect(result.scan?.status).toBe('success');
      expect(result.scan?.inserted_sessions).toBeGreaterThan(0);
      expect(result.diary?.status).toBe('success');
      expect(result.diary?.daily_log_updated).toBe(true);
      const log = db.prepare(`SELECT global_summary_ai FROM daily_logs WHERE date = ?`).get(RUN_DATE) as { global_summary_ai: string };
      expect(log.global_summary_ai).toContain('背景掃描已完成');
      expect(getSettings(db, runtime()).daily_scheduler.last_status).toBe('success');
      expect(getSettings(db, runtime()).background_scan).toMatchObject({
        last_status: 'success',
        last_scanned_projects: result.scan?.scanned_projects.length,
        last_inserted_sessions: result.scan?.inserted_sessions,
        next_interval_ms: 5 * 60_000,
      });
      const backgroundLog = JSON.parse(formatBackgroundCycleLog(result)) as { diary: { telemetry: NonNullable<typeof result.diary>['telemetry'] } };
      expect(backgroundLog.diary.telemetry).toEqual(result.diary?.telemetry);
      expect(backgroundLog).toHaveProperty('scan');
      expect((backgroundLog as { scan?: unknown }).scan).not.toHaveProperty('ai_sync');
      expect(backgroundLog.diary).not.toHaveProperty('kanban_cards_updated');
      expect(backgroundLog.diary.telemetry).not.toHaveProperty('kanban');
      expect(backgroundLog.diary.telemetry.daily_highlight.attempted).toBe(1);
      expect(backgroundLog.diary.telemetry).not.toHaveProperty('project_summaries');
    });

    it('enabled cycle 未到 daily run time 時只 scan 不寫 AI diary', async () => {
      const db = freshDb();
      updateSettings(db, { daily_scheduler: { enabled: true, run_time_local: '18:00' }, scan_interval_minutes: 5 }, runtime());
      let draftCalls = 0;

      const result = await runBackgroundCycle(db, runtime, {
        now: new Date('2026-06-30T08:00:00.000Z'),
        scanProvider: mockScanProvider(),
        globalSummaryAgent: async () => {
          draftCalls += 1;
          return { markdown: '## should not run', agent_id: 'fallback', fallback_report: null };
        },
      });

      expect(result.status).toBe('success');
      expect(result.scan?.status).toBe('success');
      expect(result.scan?.inserted_sessions).toBeGreaterThan(0);
      expect(result.diary?.status).toBe('skipped');
      expect(result.diary?.message).toContain('not arrived');
      expect(draftCalls).toBe(0);
      expect(getSettings(db, runtime()).daily_scheduler.last_run_date).toBeNull();
    });

    it('同一天已成功寫 diary 後，後續 interval 只 scan 不重跑 AI diary', async () => {
      const db = freshDb();
      db.prepare("INSERT INTO daily_scheduler_runs(date,owner_instance_id,lease_expires_at,status,started_at,completed_at) VALUES ('2026-06-30','fixture','2026-06-30T15:00:00Z','success','2026-06-30T15:00:00Z','2026-06-30T15:00:00Z')").run();
      updateSettings(db, { default_diary_agent: null, daily_scheduler: { enabled: true, run_time_local: '01:00' }, scan_interval_minutes: 5 }, runtime());
      let draftCalls = 0;

      const first = await runBackgroundCycle(db, runtime, {
        now: new Date(RUN_AT),
        scanProvider: mockScanProvider(),
        globalSummaryAgent: async () => {
          draftCalls += 1;
          return { markdown: '## first background draft', agent_id: 'fallback', fallback_report: null };
        },
      });
      expect(first.diary?.status).toBe('success');
      expect(draftCalls).toBeGreaterThan(0);
      const callsAfterFirst = draftCalls;

      const second = await runBackgroundCycle(db, runtime, {
        now: new Date('2026-06-30T18:00:00.000Z'),
        scanProvider: mockScanProvider(),
        globalSummaryAgent: async () => {
          draftCalls += 1;
          return { markdown: '## should not run twice', agent_id: 'fallback', fallback_report: null };
        },
      });

      expect(second.status).toBe('success');
      expect(second.scan?.status).toBe('success');
      expect(second.diary?.status).toBe('skipped');
      expect(second.diary?.message).toContain('already ran');
      expect(draftCalls).toBe(callsAfterFirst);
    });
  });

  describe('狀態回歸', () => {
    it('daily scheduler disabled 時仍執行 interval scan 但不寫 diary', async () => {
      const db = freshDb();
      const beforeSessions = (db.prepare(`SELECT COUNT(*) AS c FROM sessions`).get() as { c: number }).c;

      const result = await runBackgroundCycle(db, runtime, {
        now: new Date('2026-06-30T12:00:00.000Z'),
        scanProvider: mockScanProvider(),
      });

      expect(result.status).toBe('success');
      expect(result.message).toContain('daily diary did not run');
      expect(result.scan?.status).toBe('success');
      expect(result.diary?.status).toBe('skipped');
      expect(result.diary?.message).toContain('disabled');
      const afterSessions = (db.prepare(`SELECT COUNT(*) AS c FROM sessions`).get() as { c: number }).c;
      expect(afterSessions).toBeGreaterThan(beforeSessions);
    });

    it('background scan failure records one terminal failure and clears its running operation', async () => {
      const db = freshDb();
      const failingProvider = {
        scanProject() {
          throw new Error('isolated background scan failure');
        },
      };

      const result = await runBackgroundCycle(db, runtime, {
        now: new Date('2026-06-30T12:00:00.000Z'),
        scanProvider: failingProvider,
      });
      const state = getSettings(db, runtime()).background_scan;

      expect(result.status).toBe('failed');
      expect(state.running_operations).toEqual([]);
      expect(state.last_status).toBe('failed');
      expect(state.last_completed_operation).not.toBeNull();
      expect(state.last_completed_operation?.operation_id).toBeDefined();
    });

    it('background scan failure does not prevent the daily diary attempt', async () => {
      const db = freshDb();
      const failingProvider = {
        scanProject() {
          throw new Error('isolated background scan failure');
        },
      };
      let diaryAttempted = false;
      const scheduler = {
        tick: async () => {
          diaryAttempted = true;
          return { status: 'success', error_message: null, message: 'diary attempted' };
        },
      } as unknown as import('../src/services/dailyScheduler.js').DailySchedulerRuntime;

      const result = await runBackgroundCycle(db, runtime, {
        now: new Date('2026-06-30T12:00:00.000Z'),
        scanProvider: failingProvider,
        scheduler,
      });

      expect(diaryAttempted).toBe(true);
      expect(result.diary).not.toBeNull();
      expect(result.status).toBe('failed');
      expect(result.message).toContain('scan failed');
      expect(result.error_message).toContain('isolated background scan failure');
    });

    it('background scheduler downstream error still records one terminal failure', async () => {
      const db = freshDb();
      const scheduler = {
        tick: async () => {
          throw new Error('scheduler downstream failure');
        },
      } as unknown as import('../src/services/dailyScheduler.js').DailySchedulerRuntime;

      const result = await runBackgroundCycle(db, runtime, {
        now: new Date('2026-06-30T12:00:00.000Z'),
        scanProvider: mockScanProvider(),
        scheduler,
      });
      const state = getSettings(db, runtime()).background_scan;

      expect(result.status).toBe('failed');
      expect(result.error_message).toBe('scheduler downstream failure');
      expect(state.running_operations).toEqual([]);
      expect(state.last_completed_operation?.operation_id).toBeDefined();
    });

    it('background scan does not probe Antigravity while scheduler is disabled', async () => {
      const db = freshDb();
      updateSettings(db, { default_diary_agent: 'antigravity-cli' }, runtime());
      const antigravityGate = {
        ensureHealthy: async () => {
          throw new Error('health probe failure');
        },
      } as unknown as AntigravitySessionGate;

      const result = await runBackgroundCycle(db, runtime, {
        now: new Date('2026-06-30T12:00:00.000Z'),
        scanProvider: mockScanProvider(),
        antigravityGate,
      });
      const state = getSettings(db, runtime()).background_scan;

      expect(result.status).toBe('success');
      expect(result.error_message).toBeNull();
      expect(state.running_operations).toEqual([]);
      expect(state.last_completed_operation?.operation_id).toBeDefined();
    });

    it('agy session 失效時整輪跳過 AI（日誌）,不逐專案觸發登入視窗', async () => {
      const db = freshDb();
      updateSettings(
        db,
        {
          default_diary_agent: 'antigravity-cli',
          daily_scheduler: { enabled: true, run_time_local: '01:00' },
          scan_interval_minutes: 5,
        },
        runtime(),
      );

      // 先把 gate 打進 cooldown(用假 probe,完全不碰 agy);cooldown 內 runBackgroundCycle
      // 不會再送真正的 agy probe,也就不會彈登入視窗。
      // cooldown 需涵蓋本輪 cycle 時間(16:00 → 17:00 UTC 間隔 1 小時),否則 gate 會在
      // cycle 內送出真正的 agy probe。設 6 小時,確保本輪仍在 cooldown 內。
      const gate = new AntigravitySessionGate({ cooldownMs: 6 * 60 * 60_000, healthyTtlMs: 60_000 });
      await gate.ensureHealthy(new Date('2026-06-30T16:00:00.000Z').getTime(), async () => ({
        healthy: false,
        detail: 'primed dead session',
        failureCategory: 'auth',
      }));

      // 不注入任何 generator:讓 configured(agy)路徑成為唯一來源。session 失效時
      // 這條路徑會被整批 null 掉改用 deterministic fallback,完全不會 spawn agy。
      const result = await runBackgroundCycle(db, runtime, {
        now: new Date(RUN_AT),
        scanProvider: mockScanProvider(),
        antigravityGate: gate,
      });

      expect(result.antigravity_skipped).toBe(true);
      expect(result.message).toContain('已跳過 AI');
      expect(result.status).toBe('failed');
      expect(result.scan?.status).toBe('success');
      // diary 仍完成,但改用 deterministic fallback(未 spawn 任何 agy)
      expect(result.diary?.status).toBe('failed');
      const log = db.prepare(`SELECT global_summary_ai FROM daily_logs WHERE date = ?`).get(RUN_DATE) as { global_summary_ai: string };
      expect(log).toBeUndefined();
    });

    it('interval 由 settings 決定且有安全下限', () => {
      const db = freshDb();
      expect(backgroundIntervalMs(getSettings(db, runtime()))).toBe(60 * 60_000);

      const updated = updateSettings(db, { scan_interval_minutes: 5 }, runtime());
      expect(backgroundIntervalMs(updated)).toBe(5 * 60_000);
    });

    it('LaunchAgent startup delay is bounded so app Core can become responsive first', () => {
      expect(backgroundStartupDelayMs('45000')).toBe(45_000);
      expect(backgroundStartupDelayMs('-1')).toBe(0);
      expect(backgroundStartupDelayMs('999999')).toBe(120_000);
      expect(backgroundStartupDelayMs('invalid')).toBe(0);
    });

    it('background wait always clears its polling interval after timeout or early stop', async () => {
      vi.useFakeTimers();
      try {
        const normal = sleepUntilNextBackgroundCycle(1_000, () => false);
        await vi.advanceTimersByTimeAsync(1_000);
        await normal;
        expect(vi.getTimerCount()).toBe(0);

        let stopping = false;
        const stopped = sleepUntilNextBackgroundCycle(5_000, () => stopping);
        stopping = true;
        await vi.advanceTimersByTimeAsync(250);
        await stopped;
        expect(vi.getTimerCount()).toBe(0);
      } finally {
        vi.useRealTimers();
      }
    });
  });
});
