import { completeHighlightHistory } from './support/completeHighlightHistory.js';
import { describe, expect, it } from 'vitest';
import { openDb } from '../src/db/index.js';
import { seedDatabase } from '../src/db/seed.js';
import { createServer } from '../src/server.js';
import { DailySchedulerRuntime, renewLeaseOnTimer } from '../src/services/dailyScheduler.js';
import { getSettings, updateSettings } from '../src/services/settings.js';
import { buildSchedulerPreflight } from '../src/services/schedulerPreflight.js';
import { runSchedulerTickWithRecovery } from '../src/services/schedulerRecovery.js';
import { listenOnLoopback } from './support/listenOnLoopback.js';

const TODAY = '2026-06-30';
const RUN_AT = new Date('2026-06-30T12:00:00.000Z'); // 2026-06-30 20:00 Asia/Taipei

function freshDb() {
  const db = openDb(':memory:');
  seedDatabase(db, { today: TODAY, days: 15, seed: 1337 });
  completeHighlightHistory(db, '2026-06-30');
  // Same-day tests start with completed yesterday; missing-day recovery is tested separately.
  db.prepare("INSERT INTO daily_scheduler_runs(date,owner_instance_id,lease_expires_at,status,started_at,completed_at) VALUES ('2026-06-29','fixture','2026-06-29T15:00:00Z','success','2026-06-29T15:00:00Z','2026-06-29T15:00:00Z')").run();
  return db;
}

function runtime() {
  return { activeDbPath: ':memory:', projectRoots: [] };
}

describe('Daily scheduler', () => {
  describe('function 邏輯', () => {
    it('daily scheduler run-now 只產生 global daily log，不寫任何專案摘要或日記', async () => {
      const db = freshDb();
      const stored = () => [db.prepare('SELECT * FROM project_summaries ORDER BY project_id').all(), db.prepare('SELECT * FROM project_daily_diaries ORDER BY date, project_id').all()];
      const before = stored();
      const scheduler = new DailySchedulerRuntime(db, runtime, { globalSummaryAgent: null });

      const result = await scheduler.runNow({ force: true, now: RUN_AT });

      expect(result.status).toBe('failed');
      expect(result.daily_log_updated).toBe(true);
      expect(stored()).toEqual(before);
      const log = db.prepare(`SELECT global_summary_ai, summary_status, per_project_summary FROM daily_logs WHERE date = ?`).get(TODAY) as {
        global_summary_ai: string; summary_status: string; per_project_summary: string;
      };
      expect(log.summary_status).toBe('ai_generated');
      expect(log.global_summary_ai).toContain('每日開發重點');
      expect(log.global_summary_ai).toContain('達成');
      expect(log.global_summary_ai.toLowerCase()).not.toContain('kanban');
      expect(log.per_project_summary.toLowerCase()).not.toContain('kanban');
      expect(log.global_summary_ai).not.toContain('Projects checked');
      expect(getSettings(db, runtime()).daily_scheduler.last_status).toBe('failed');
      expect(result.telemetry.daily_highlight).toMatchObject({ attempted: 1, provider_success: 0, fallback: 1, failed: 0, skipped: 0 });
      expect(result.telemetry).not.toHaveProperty('project_summaries');
      expect(result.telemetry).not.toHaveProperty('daily_diaries');
      const persisted = db.prepare(`SELECT telemetry_json FROM daily_scheduler_runs WHERE date = ?`).get(TODAY) as { telemetry_json: string };
      expect(JSON.parse(persisted.telemetry_json)).toEqual(result.telemetry);
    });

    it('automatic tick 只在 enabled / 到達時間 / 今日未跑時執行', async () => {
      const db = freshDb();
      const scheduler = new DailySchedulerRuntime(db, runtime, {
        globalSummaryAgent: async () => ({ markdown: '## fixture highlight', agent_id: 'custom-fixture', fallback_report: null }),
      });

      expect((await scheduler.tick(new Date('2026-06-30T12:00:00.000Z'))).status).toBe('skipped');
      updateSettings(db, { daily_scheduler: { enabled: true, run_time_local: '21:00' } }, runtime());
      expect((await scheduler.tick(new Date('2026-06-30T12:00:00.000Z'))).message).toContain('not arrived');
      updateSettings(db, { daily_scheduler: { enabled: true, run_time_local: '18:00' } }, runtime());
      expect((await scheduler.tick(new Date('2026-06-30T12:00:00.000Z'))).status).toBe('success');
      expect((await scheduler.tick(new Date('2026-06-30T13:00:00.000Z'))).message).toContain('already ran');
      expect((await scheduler.tick(new Date('2026-06-30T13:01:00.000Z'))).message).toContain('already ran');
      expect((await scheduler.runNow({ force: true, now: new Date('2026-06-30T13:05:00.000Z') })).status).toBe('success');
    });

    it('daily scheduler global highlight uses persisted prompt override', async () => {
      const db = freshDb();
      db.prepare('UPDATE sessions SET command=?, summary=?, redacted_log_excerpt=?').run('SESSION_PRIVATE_SENTINEL', 'SESSION_PRIVATE_SENTINEL', 'SESSION_PRIVATE_SENTINEL');
      updateSettings(db, {
        ai_prompts: { daily_highlight: '請用 PM 交接語氣整理每日重點。' },
      }, runtime());
      let seenPrompt = '';
      const scheduler = new DailySchedulerRuntime(db, runtime, {
        globalSummaryAgent: async (prompt) => {
          seenPrompt = prompt;
          return { markdown: '## 今日開發重點\n- 達成：測試\n- 阻礙：無\n- 下一步：交接', agent_id: 'custom-fixture', fallback_report: null };
        },
      });

      const result = await scheduler.runNow({ force: true, now: RUN_AT });

      expect(result.status).toBe('success');
      expect(seenPrompt).toContain('請用 PM 交接語氣整理每日重點。');
      expect(seenPrompt).toContain('SAFETY_CONSTRAINTS');
      expect(seenPrompt).toContain('STRUCTURED_DATA');
      expect(seenPrompt).toContain(`target_date=${TODAY}`);
      expect(seenPrompt).toContain('唯一允許使用的目標日期');
      expect(seenPrompt).not.toContain('SESSION_PRIVATE_SENTINEL');
    });

    it('global summary 空輸出只重試一次，成功後標記 AI 成功', async () => {
      const db = freshDb();
      let calls = 0;
      const scheduler = new DailySchedulerRuntime(db, runtime, {
        globalSummaryAgent: async () => {
          calls += 1;
          if (calls === 1) return { markdown: '', agent_id: 'antigravity-cli', fallback_report: null };
          return { markdown: `## 每日開發重點（${TODAY}）\n- 達成：重試成功。`, agent_id: 'antigravity-cli', fallback_report: null };
        },
      });

      const result = await scheduler.runNow({ force: true, now: RUN_AT });

      expect(result.status).toBe('success');
      expect(calls).toBe(2);
      expect(result.telemetry.daily_highlight.provider_success).toBe(1);
      expect(db.prepare(`SELECT summary_outcome, global_summary_ai FROM daily_logs WHERE date = ?`).get(TODAY)).toEqual({
        summary_outcome: 'ai_generated',
        global_summary_ai: `## 每日開發重點（${TODAY}）\n- 達成：重試成功。`,
      });
    });

    it('global summary 認證失敗不重試，保留固定規則備援', async () => {
      const db = freshDb();
      let calls = 0;
      const scheduler = new DailySchedulerRuntime(db, runtime, {
        globalSummaryAgent: async () => {
          calls += 1;
          return { markdown: '固定規則摘要', agent_id: 'fallback', fallback_report: 'provider authentication failed', failure_category: 'auth' };
        },
      });

      await scheduler.runNow({ force: true, now: RUN_AT });

      expect(calls).toBe(1);
      expect(db.prepare(`SELECT summary_outcome FROM daily_logs WHERE date = ?`).get(TODAY)).toEqual({
        summary_outcome: 'deterministic_fallback',
      });
    });

    it('preserves legacy cards and omits Kanban from prompts and new telemetry', async () => {
      const db = freshDb();
      db.prepare("INSERT INTO kanban_cards (project_id, title, status, created_at, updated_at) VALUES (1, 'Old card', 'done', '2020-01-01', '2020-01-01')").run();
      const before = db.prepare('SELECT * FROM kanban_cards ORDER BY id').all();
      let prompt = '';
      const scheduler = new DailySchedulerRuntime(db, runtime, {
        globalSummaryAgent: async value => { prompt = value; return { markdown: '## highlight', agent_id: 'custom-fixture', fallback_report: null }; },
      });
      const result = await scheduler.runNow({ force: true, now: RUN_AT });
      expect(result.status).toBe('success');
      expect(db.prepare('SELECT * FROM kanban_cards ORDER BY id').all()).toEqual(before);
      expect(prompt.toLowerCase()).not.toContain('kanban');
      expect(result.telemetry).not.toHaveProperty('kanban');
      expect(result).not.toHaveProperty('kanban_cards_updated');
      expect(result).not.toHaveProperty('kanban_ai_sync');
      const stored = db.prepare('SELECT telemetry_json FROM daily_scheduler_runs WHERE date = ?').get(TODAY) as { telemetry_json: string };
      expect(JSON.parse(stored.telemetry_json)).not.toHaveProperty('kanban');
      const legacy = { ...JSON.parse(stored.telemetry_json), kanban: { legacy: true } };
      delete legacy.progress;
      db.prepare('UPDATE daily_scheduler_runs SET telemetry_json = ? WHERE date = ?').run(JSON.stringify(legacy), TODAY);
      expect(scheduler.getStatus().last_telemetry).toMatchObject({ daily_highlight: result.telemetry.daily_highlight });
      expect(scheduler.getStatus().last_telemetry).not.toHaveProperty('progress');
    });

    it('scheduler uses a Taipei calendar date and reports the highlight counter', async () => {
      const db = freshDb();
      const scheduler = new DailySchedulerRuntime(db, runtime, {
        globalSummaryAgent: async () => ({ markdown: '## fixture highlight', agent_id: 'custom-fixture', fallback_report: null }),
      });

      const result = await scheduler.runNow({ force: true, now: new Date('2026-06-30T12:30:00.000Z') });

      expect(result.status).toBe('success');
      expect(result.date).toBe(TODAY);
      expect(result.daily_highlight_updated).toBe(1);
    });

    it('01:00 automatic scheduler summarizes only the current Taipei day activity and stays idempotent', async () => {
      const db = freshDb();
      completeHighlightHistory(db, '2026-07-01');
      const targetDate = '2026-07-01';
      db.prepare("INSERT INTO daily_scheduler_runs(date,owner_instance_id,lease_expires_at,status,started_at,completed_at) VALUES ('2026-06-30','fixture','2026-06-30T15:00:00Z','success','2026-06-30T15:00:00Z','2026-06-30T15:00:00Z')").run();
      db.prepare(`DELETE FROM sessions WHERE date(start_time, '+8 hours') = ?`).run(targetDate);
      db.prepare(
        `INSERT INTO sessions (project_id, agent_name, model, start_time, token_total, source_log_ref, command, summary)
         VALUES (1, 'codex-cli', 'gpt-5-codex', '2026-06-30T16:30:00.000Z', 321, 'test://same-day', 'same day task', 'same day summary')`,
      ).run();
      updateSettings(db, { daily_scheduler: { enabled: true, run_time_local: '01:00' } }, runtime());
      const prompts: string[] = [];
      const scheduler = new DailySchedulerRuntime(db, runtime, {
        globalSummaryAgent: async (prompt) => { prompts.push(prompt); return { markdown: '## fixture highlight', agent_id: 'custom-fixture', fallback_report: null }; },
      });
      const runAt = new Date('2026-06-30T17:00:00.000Z'); // 2026-07-01 01:00 Asia/Taipei

      const result = await scheduler.tick(runAt);

      expect(result.status).toBe('success');
      expect(result.date).toBe(targetDate);
      expect(prompts).toHaveLength(1);
      expect(prompts[0]).toContain(`target_date=${targetDate}`);
      expect(db.prepare(`SELECT status FROM daily_scheduler_runs WHERE date = ?`).get(targetDate)).toEqual({ status: 'success' });
      expect(db.prepare(`SELECT date FROM daily_logs WHERE date = ?`).get(targetDate)).toEqual({ date: targetDate });
      expect(getSettings(db, runtime()).daily_scheduler.semantics_version).toBe('same-taipei-day-v1');
      expect((await scheduler.tick(new Date('2026-06-30T18:00:00.000Z'))).message).toContain('already ran');
    });

    it('current Taipei date crosses the year boundary safely', async () => {
      const db = freshDb();
      const scheduler = new DailySchedulerRuntime(db, runtime, {
        globalSummaryAgent: async () => ({markdown:'## fixture highlight',agent_id:'custom-fixture',fallback_report:null}),
      });

      const result = await scheduler.runNow({ force: true, now: new Date('2026-12-31T17:00:00.000Z') });

      expect(result.status).toBe('success');
      expect(result.date).toBe('2027-01-01');
      expect(db.prepare(`SELECT status FROM daily_scheduler_runs WHERE date = ?`).get('2027-01-01')).toEqual({ status: 'success' });
    });

    it('current scheduler semantics safely reruns one old same-date success, then skips', async () => {
      const db = freshDb();
      updateSettings(db, { daily_scheduler: { enabled: true, run_time_local: '18:00' } }, runtime());
      db.prepare(
        `INSERT INTO daily_scheduler_runs
         (date, owner_instance_id, lease_expires_at, status, started_at, completed_at, error)
         VALUES (?, 'legacy-owner', '2026-06-30T11:00:00.000Z', 'success', '2026-06-30T10:00:00.000Z', '2026-06-30T10:05:00.000Z', NULL)`,
      ).run(TODAY);
      db.prepare('DELETE FROM daily_logs WHERE date = ?').run(TODAY);
      let highlightCalls = 0;
      const scheduler = new DailySchedulerRuntime(db, runtime, {
        globalSummaryAgent: async () => { highlightCalls += 1; return { markdown: '## current semantics', agent_id: 'custom-fixture', fallback_report: null }; },
      });

      const first = await scheduler.tick(RUN_AT);
      expect(first.status).toBe('success');
      expect(highlightCalls).toBeGreaterThan(0);
      expect(getSettings(db, runtime()).daily_scheduler.semantics_version).toBe('same-taipei-day-v1');
      const callsAfterFirst = highlightCalls;

      const second = await scheduler.tick(new Date('2026-06-30T13:00:00.000Z'));
      expect(second.status).toBe('skipped');
      expect(second.message).toContain('already ran');
      expect(highlightCalls).toBe(callsAfterFirst);
    });

    it('scheduler respects a live lease, recovers an expired lease, and keeps ordinary success idempotent', async () => {
      const db = freshDb();
      updateSettings(db, { daily_scheduler: { enabled: true, run_time_local: '00:00' } }, runtime());
      const scheduler = new DailySchedulerRuntime(db, runtime, {
        globalSummaryAgent: async () => ({ markdown: '## fixture highlight', agent_id: 'custom-fixture', fallback_report: null }),
      });
      db.prepare(
        `INSERT INTO daily_scheduler_runs
         (date, owner_instance_id, lease_expires_at, status, started_at, completed_at, error)
         VALUES (?, 'other-live-owner', ?, 'running', ?, NULL, NULL)`,
      ).run(TODAY, '2026-06-30T12:10:00.000Z', '2026-06-30T12:00:00.000Z');

      expect((await scheduler.runNow({ now: new Date('2026-06-30T12:01:00.000Z') })).status).toBe('skipped');
      db.prepare(`UPDATE daily_scheduler_runs SET lease_expires_at = ? WHERE date = ?`).run(
        '2026-06-30T11:59:00.000Z',
        TODAY,
      );
      expect((await scheduler.runNow({ now: new Date('2026-06-30T12:02:00.000Z') })).status).toBe('success');
      expect((await scheduler.runNow({ now: new Date('2026-06-30T12:03:00.000Z') })).status).toBe('skipped');
      expect(db.prepare(`SELECT status FROM daily_scheduler_runs WHERE date = ?`).get(TODAY)).toEqual({
        status: 'success',
      });
    });

    it('scheduler refuses to finalize success after another owner takes the lease', async () => {
      const db = freshDb();
      let release!: () => void;
      let started!: () => void;
      const waiting = new Promise<void>((resolve) => { release = resolve; });
      const observed = new Promise<void>((resolve) => { started = resolve; });
      const scheduler = new DailySchedulerRuntime(db, runtime, {
        globalSummaryAgent: async () => {
          started();
          await waiting;
          return { markdown: '## highlight', agent_id: 'custom-fixture', fallback_report: null };
        },
      });

      const running = scheduler.runNow({ force: true, now: RUN_AT });
      await observed;
      db.prepare(`UPDATE daily_scheduler_runs SET owner_instance_id = 'other-owner' WHERE date = ?`).run(TODAY);
      release();
      const result = await running;

      expect(result.status).toBe('failed');
      expect(result.message).toContain('lease was lost');
      expect(result.message).toContain('failure_state_not_persisted');
      expect(getSettings(db, runtime()).daily_scheduler.semantics_version).toBeNull();
      expect(db.prepare(`SELECT status, owner_instance_id FROM daily_scheduler_runs WHERE date = ?`).get(TODAY)).toEqual({
        status: 'running',
        owner_instance_id: 'other-owner',
      });
    });

    it('keeps the target date fixed while lease completion uses an advancing clock', async () => {
      const db = freshDb();
      let tick = 0;
      const scheduler = new DailySchedulerRuntime(db, runtime, {
        globalSummaryAgent: null,
                leaseNow: () => new Date(RUN_AT.getTime() + (++tick * 1000)),
      });

      const result = await scheduler.runNow({ force: true, now: RUN_AT });
      const row = db.prepare(`SELECT date, started_at, completed_at FROM daily_scheduler_runs WHERE date = ?`).get(TODAY) as {
        date: string; started_at: string; completed_at: string;
      };
      expect(result.date).toBe(TODAY);
      expect(row.date).toBe(TODAY);
      expect(Date.parse(row.completed_at)).toBeGreaterThan(Date.parse(row.started_at));
    });

    it('aborts the shared provider context and fences the write when lease generation is lost', async () => {
      const db = freshDb();
      const before = db.prepare('SELECT * FROM daily_logs WHERE date = ?').get(TODAY);
      let observedAbort = false;
      const scheduler = new DailySchedulerRuntime(db, runtime, {
        globalSummaryAgent: async (_prompt, context) => {
          context?.signal?.addEventListener('abort', () => { observedAbort = true; }, { once: true });
          db.prepare(`UPDATE daily_scheduler_runs SET owner_instance_id = 'new-owner', lease_generation = lease_generation + 1 WHERE date = ?`).run(TODAY);
          context?.assertLease?.();
          return { markdown: '## stale write', agent_id: 'custom-test-agent', fallback_report: null };
        },
      });

      const result = await scheduler.runNow({ force: true, now: RUN_AT });
      const after = db.prepare('SELECT * FROM daily_logs WHERE date = ?').get(TODAY);
      expect(result.status).toBe('failed');
      expect(result.telemetry.daily_highlight.attempted).toBe(0);
      expect(observedAbort).toBe(true);
      expect(after).toEqual(before);
    });

    it('scheduler final transaction failure rolls back success and reports when failure state cannot persist', async () => {
      const db = freshDb();
      db.exec(`
        CREATE TRIGGER fail_daily_highlight BEFORE INSERT ON daily_logs
        BEGIN SELECT RAISE(ABORT, 'forced final transaction failure'); END;
        CREATE TRIGGER fail_scheduler_state BEFORE UPDATE ON daily_scheduler_runs
        BEGIN SELECT RAISE(ABORT, 'forced terminal state failure'); END;
      `);
      const scheduler = new DailySchedulerRuntime(db, runtime, {
        globalSummaryAgent: null,
      });

      const result = await scheduler.runNow({ force: true, now: RUN_AT });

      expect(result.status).toBe('failed');
      expect(result.daily_highlight_updated).toBe(0);
      expect(result.daily_log_updated).toBe(false);
      expect(result.message).toContain('failure_state_not_persisted');
      expect(db.prepare(`SELECT status FROM daily_scheduler_runs WHERE date = ?`).get(TODAY)).toEqual({
        status: 'running',
      });
    });
  });

  describe('Mock API', () => {
    it('scheduler status 與 run endpoint 可被 UI 呼叫', async () => {
      const db = freshDb();
      updateSettings(db, { daily_scheduler: { enabled: true, run_time_local: '18:00' } }, runtime());
      const scheduler = new DailySchedulerRuntime(db, runtime, {
        globalSummaryAgent: async () => ({ markdown: '## fixture highlight', agent_id: 'custom-fixture', fallback_report: null }),
                now: () => RUN_AT,
      });
      const app = createServer(db, {
        dailyScheduler: scheduler,
        agentDetector: async () => ({
          checked_at: '2026-06-30T12:00:00.000Z',
          agents: [
            {
              id: 'codex-cli',
              display_name: 'Codex CLI',
              available: true,
              binary_path: '/tmp/codex',
              version: 'codex 1.0',
              status: 'connected',
              error_message: null,
              checked_at: '2026-06-30T12:00:00.000Z',
            },
          ],
        }),
      });
      const server = await listenOnLoopback(app);
      try {
        const address = server.address();
        if (!address || typeof address === 'string') throw new Error('test server failed to listen');
        const base = `http://127.0.0.1:${address.port}`;

        const status = await fetch(`${base}/api/scheduler/daily`);
        expect(status.status).toBe(200);
        const statusBody = (await status.json()) as { enabled: boolean };
        expect(statusBody.enabled).toBe(true);

        const preflight = await fetch(`${base}/api/scheduler/daily/preflight`);
        expect(preflight.status).toBe(200);
        const preflightBody = (await preflight.json()) as { overall_status: string; checks: Array<{ id: string; status: string }> };
        expect(preflightBody.overall_status).toBe('ok');
        expect(preflightBody.checks.map((check) => check.id)).toEqual([
          'core_health',
          'scheduler_settings',
          'agent_detection',
          'scan_provider',
        ]);

        const run = await fetch(`${base}/api/scheduler/daily/run`, { method: 'POST' });
        const body = (await run.json()) as { status: string; date: string; daily_log_updated: boolean; preflight: { overall_status: string } };
        expect(run.status).toBe(200);
        expect(body.status).toBe('success');
        expect(body.date).toBe(TODAY);
        expect(body.daily_log_updated).toBe(true);
        expect(body.preflight.overall_status).toBe('ok');
        expect(db.prepare(`SELECT status FROM daily_scheduler_runs WHERE date = ?`).get(TODAY)).toEqual({ status: 'success' });
      } finally {
        await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
      }
    });
  });

  describe('狀態回歸', () => {
    it('preflight agent detection failure becomes warning and deterministic fallback can proceed', async () => {
      const db = freshDb();
      const settings = getSettings(db, runtime());

      const preflight = await buildSchedulerPreflight({
        settings,
        core: { contract_version: 'core-api-v9', db_path: ':memory:', project_roots: [] },
        agentDetector: async () => {
          throw new Error('agent detector unavailable');
        },
        now: () => new Date('2026-06-30T12:00:00.000Z'),
      });

      expect(preflight.overall_status).toBe('warning');
      expect(preflight.checks.find((check) => check.id === 'agent_detection')?.message).toContain('fallback');
    });

    it('recovery tick marks long sleep-like gaps and still calls scheduler tick', async () => {
      const calls: string[] = [];
      const scheduler = {
        tick: async (now: Date) => {
          calls.push(now.toISOString());
          return {
            status: 'skipped',
            date: now.toISOString().slice(0, 10),
            message: 'test tick',
            project_count: 0,
            daily_log_updated: false,
            project_drafts_updated: 0,
            error_message: null,
          };
        },
      } as unknown as DailySchedulerRuntime;
      const state = { lastTickAt: null as number | null };

      const first = runSchedulerTickWithRecovery(scheduler, state, {
        intervalMs: 60_000,
        now: new Date('2026-06-30T12:00:00.000Z'),
      });
      expect(first.recovery).toBe(false);
      await first.result;

      const second = runSchedulerTickWithRecovery(scheduler, state, {
        intervalMs: 60_000,
        now: new Date('2026-06-30T12:05:30.000Z'),
      });
      expect(second.recovery).toBe(true);
      expect(second.elapsed_ms).toBe(330_000);
      await second.result;
      expect(calls).toEqual(['2026-06-30T12:00:00.000Z', '2026-06-30T12:05:30.000Z']);
    });

    it('keeps Core alive when a lease renewal hits database is locked, and retries next interval', () => {
      const locked = Object.assign(new Error('database is locked'), { code: 'SQLITE_BUSY' });
      let lost = 0;
      expect(() => renewLeaseOnTimer(() => { throw locked; }, () => { lost += 1; })).not.toThrow();
      expect(renewLeaseOnTimer(() => { throw locked; }, () => { lost += 1; })).toBe('busy');
      expect(lost).toBe(0);
      expect(renewLeaseOnTimer(() => true, () => { lost += 1; })).toBe('renewed');
      expect(renewLeaseOnTimer(() => false, () => { lost += 1; })).toBe('lost');
      expect(lost).toBe(1);
      expect(renewLeaseOnTimer(() => { throw new Error('disk I/O error'); }, () => { lost += 1; })).toBe('lost');
      expect(lost).toBe(2);
    });

    it('keeps Core alive when a scheduler tick fails (e.g. database is locked)', async () => {
      const locked = Object.assign(new Error('database is locked'), { code: 'SQLITE_BUSY' });
      const scheduler = { tick: async () => { throw locked; } } as unknown as DailySchedulerRuntime;
      const errors: unknown[] = [];
      const tick = runSchedulerTickWithRecovery(scheduler, { lastTickAt: null }, {
        intervalMs: 60_000,
        now: new Date('2026-06-30T12:00:00.000Z'),
        onError: (err) => errors.push(err),
      });
      await expect(tick.result).resolves.toBeNull();
      expect(errors).toEqual([locked]);
    });
  });
});
