import { completeHighlightHistory } from './support/completeHighlightHistory.js';
import { describe, expect, it } from 'vitest';
import { openDb } from '../src/db/index.js';
import { seedDatabase } from '../src/db/seed.js';
import { updateSettings } from '../src/services/settings.js';
import { DailySchedulerRuntime } from '../src/services/dailyScheduler.js';

const runtime = () => ({ activeDbPath: ':memory:', projectRoots: [] });
const good = async () => ({ markdown: '## recovered', agent_id: 'custom-fixture' as const, fallback_report: null });

function setup(completeBefore = '2026-06-30') {
  const db = openDb(':memory:');
  seedDatabase(db, { today: '2026-06-30', days: 3, seed: 1337 });
  completeHighlightHistory(db, completeBefore);
  updateSettings(db, { default_diary_agent: 'claude-code', daily_scheduler: { enabled: true, run_time_local: '23:40' } }, runtime());
  return db;
}

function failedRow(db: ReturnType<typeof setup>, date: string, completed: string, error = 'AI_PROVIDER_UNAVAILABLE: fixture') {
  db.prepare(`INSERT OR REPLACE INTO daily_scheduler_runs(date,owner_instance_id,lease_expires_at,status,started_at,completed_at,error) VALUES (?,'old',?,'failed',?,?,?)`)
    .run(date, completed, completed, completed, error);
}

describe('daily scheduler retry policy', () => {
  it('a fresh failure on an older date no longer blocks today', async () => {
    const db = setup();
    failedRow(db, '2026-06-29', '2026-06-30T15:30:00Z');
    const scheduler = new DailySchedulerRuntime(db, runtime, { globalSummaryAgent: good });
    const result = await scheduler.tick(new Date('2026-06-30T15:40:00Z'));
    expect(result.date).toBe('2026-06-30');
    expect(result.status).toBe('success');
    db.close();
  });

  it('today still waits for its own backoff after it failed', async () => {
    const db = setup();
    failedRow(db, '2026-06-30', '2026-06-30T15:39:00Z');
    let calls = 0;
    const scheduler = new DailySchedulerRuntime(db, runtime, { globalSummaryAgent: async () => { calls++; return good(); } });
    expect((await scheduler.tick(new Date('2026-06-30T15:45:00Z'))).status).toBe('skipped');
    expect(calls).toBe(0);
    db.close();
  });

  it('database-locked failures are retried instead of being abandoned', async () => {
    const db = setup('2026-07-01');
    failedRow(db, '2026-06-29', '2026-06-29T12:00:00Z', 'database is locked');
    const scheduler = new DailySchedulerRuntime(db, runtime, { globalSummaryAgent: good });
    const result = await scheduler.tick(new Date('2026-07-01T02:00:00Z'));
    expect(result.date).toBe('2026-06-29');
    expect(result.status).toBe('success');
    db.close();
  });

  it('after three AI failures the date keeps its deterministic fallback and stops retrying', async () => {
    const db = setup();
    const failing = new DailySchedulerRuntime(db, runtime, { globalSummaryAgent: null });
    const first = await failing.runNow({ force: true, now: new Date('2026-06-30T15:40:00Z') });
    const second = await failing.runNow({ force: true, now: new Date('2026-06-30T15:41:00Z') });
    const third = await failing.runNow({ force: true, now: new Date('2026-06-30T15:42:00Z') });
    expect([first.status, second.status]).toEqual(['failed', 'failed']);
    expect(third.status).toBe('success');
    expect(third.message).toContain('固定規則');
    const log = db.prepare(`SELECT summary_outcome, global_summary_ai FROM daily_logs WHERE date = '2026-06-30'`).get() as { summary_outcome: string; global_summary_ai: string };
    expect(log.summary_outcome).toBe('deterministic_fallback');
    expect(log.global_summary_ai.trim().length).toBeGreaterThan(0);

    let calls = 0;
    const later = new DailySchedulerRuntime(db, runtime, { globalSummaryAgent: async () => { calls++; return good(); } });
    expect((await later.tick(new Date('2026-07-01T02:00:00Z'))).status).toBe('skipped');
    expect(calls).toBe(0);
    db.close();
  });

  it('a successful AI run resets the failure counter', async () => {
    const db = setup();
    const failing = new DailySchedulerRuntime(db, runtime, { globalSummaryAgent: null });
    await failing.runNow({ force: true, now: new Date('2026-06-30T15:40:00Z') });
    await failing.runNow({ force: true, now: new Date('2026-06-30T15:41:00Z') });
    const ok = new DailySchedulerRuntime(db, runtime, { globalSummaryAgent: good });
    expect((await ok.runNow({ force: true, now: new Date('2026-06-30T15:42:00Z') })).status).toBe('success');
    const third = await failing.runNow({ force: true, now: new Date('2026-06-30T15:43:00Z') });
    expect(third.status).toBe('failed');
    db.close();
  });
});
