import { describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb } from '../src/db/index.js';
import { SCHEMA_VERSION } from '../src/db/schema.js';

const schemaV8 = readFileSync(fileURLToPath(new URL('./fixtures/devdiary-v0.1.4-schema-v8.sql', import.meta.url)), 'utf8');

function seedV8Database(path: string): void {
  const legacy = new Database(path);
  legacy.exec(schemaV8);
  legacy.prepare(`INSERT INTO schema_meta (key,value) VALUES ('schema_version','8')`).run();
  legacy.prepare(`INSERT INTO projects (id,name,root_path,tracking_status,created_at)
    VALUES (1,'Fixture project','/tmp/devdiary-fixture-project','active','2026-10-01T00:00:00.000Z')`).run();
  legacy.prepare(`INSERT INTO project_summaries (project_id,markdown_ai,markdown_user,ai_updated_at,user_updated_at)
    VALUES (1,'AI summary v8','User summary v8','2026-10-01T01:00:00.000Z','2026-10-01T02:00:00.000Z')`).run();
  legacy.prepare(`INSERT INTO daily_logs (date,global_summary_ai,fallback_report,summary_status)
    VALUES ('2026-10-01','Daily summary v8','no_active_session','ai_generated'),
           ('2026-10-02','Fallback summary v8','provider_failed','pending')`).run();
  legacy.prepare(`INSERT INTO project_daily_diaries
    (project_id,date,markdown,status,fallback_report,created_at,updated_at)
    VALUES (1,'2026-10-01','Confirmed diary v8','confirmed',NULL,'2026-10-01','2026-10-01'),
           (1,'2026-10-02','Fallback diary v8','ai_generated','no_active_session','2026-10-02','2026-10-02')`).run();
  legacy.prepare(`INSERT INTO sessions (project_id,agent_name,model,start_time,summary,source_log_ref)
    VALUES (1,'codex','fixture-model','2026-10-01T03:00:00.000Z','Session summary v8','fixture-session-v8')`).run();
  legacy.close();
}

function counts(db: Database.Database) {
  const count = (table: string) => (db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get() as { count: number }).count;
  return {
    projects: count('projects'),
    summaries: count('project_summaries'),
    dailyLogs: count('daily_logs'),
    diaries: count('project_daily_diaries'),
    sessions: count('sessions'),
  };
}

function expectMigratedValues(db: Database.Database): void {
  expect(db.prepare(`SELECT value FROM schema_meta WHERE key='schema_version'`).get()).toEqual({ value: '14' });
  expect(db.prepare(`SELECT markdown_ai,markdown_user,summary_date FROM project_summaries WHERE project_id=1`).get()).toEqual({
    markdown_ai: 'AI summary v8',
    markdown_user: 'User summary v8',
    summary_date: null,
  });
  expect(db.prepare(`SELECT date,global_summary_ai,summary_outcome FROM daily_logs ORDER BY date`).all()).toEqual([
    { date: '2026-10-01', global_summary_ai: 'Daily summary v8', summary_outcome: 'no_active_session' },
    { date: '2026-10-02', global_summary_ai: 'Fallback summary v8', summary_outcome: 'deterministic_fallback' },
  ]);
  expect(db.prepare(`SELECT date,markdown,status,outcome FROM project_daily_diaries ORDER BY date`).all()).toEqual([
    { date: '2026-10-01', markdown: 'Confirmed diary v8', status: 'confirmed', outcome: 'confirmed' },
    { date: '2026-10-02', markdown: 'Fallback diary v8', status: 'ai_generated', outcome: 'no_active_session' },
  ]);
  expect(db.prepare(`SELECT agent_name,model,summary,source_log_ref FROM sessions`).all()).toEqual([
    { agent_name: 'codex', model: 'fixture-model', summary: 'Session summary v8', source_log_ref: 'fixture-session-v8' },
  ]);
  expect(counts(db)).toEqual({ projects: 1, summaries: 1, dailyLogs: 2, diaries: 2, sessions: 1 });
}

describe('v0.1.4 schema v8 upgrade', () => {
  it('preserves all existing rows and derives additive outcome columns at the current schema', () => {
    const root = mkdtempSync(join(tmpdir(), 'devdiary-v015-v8-migration-'));
    const path = join(root, 'DevDiary.sqlite');
    seedV8Database(path);

    try {
      const migrated = openDb(path);
      expect(SCHEMA_VERSION).toBe('14');
      expectMigratedValues(migrated);
      migrated.close();

      const reopened = openDb(path);
      expectMigratedValues(reopened);
      reopened.close();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('backfills outcome columns that were added before an interrupted v8 upgrade', () => {
    const root = mkdtempSync(join(tmpdir(), 'devdiary-v015-v8-partial-migration-'));
    const path = join(root, 'DevDiary.sqlite');
    seedV8Database(path);
    const interrupted = new Database(path);
    interrupted.exec(`ALTER TABLE daily_logs ADD COLUMN summary_outcome TEXT NOT NULL DEFAULT 'pending'`);
    interrupted.exec(`ALTER TABLE project_daily_diaries ADD COLUMN outcome TEXT NOT NULL DEFAULT 'ai_generated'`);
    interrupted.close();

    try {
      const recovered = openDb(path);
      expectMigratedValues(recovered);
      recovered.close();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('rolls back interrupted DDL and backfills together, then retries safely', () => {
    const root = mkdtempSync(join(tmpdir(), 'devdiary-v015-v8-rollback-'));
    const path = join(root, 'DevDiary.sqlite');
    seedV8Database(path);
    const legacy = new Database(path);
    legacy.exec(`CREATE TRIGGER interrupt_v10_migration BEFORE UPDATE ON schema_meta
      WHEN NEW.key='schema_version' AND NEW.value='14'
      BEGIN SELECT RAISE(ABORT, 'simulated migration interruption'); END`);
    legacy.close();

    try {
      expect(() => openDb(path)).toThrow('simulated migration interruption');

      const afterInterruption = new Database(path);
      expect(afterInterruption.prepare(`SELECT value FROM schema_meta WHERE key='schema_version'`).get()).toEqual({ value: '8' });
      expect(afterInterruption.prepare(`PRAGMA table_info(daily_logs)`).all()).not.toEqual(
        expect.arrayContaining([expect.objectContaining({ name: 'summary_outcome' })]),
      );
      expect(afterInterruption.prepare(`PRAGMA table_info(project_daily_diaries)`).all()).not.toEqual(
        expect.arrayContaining([expect.objectContaining({ name: 'outcome' })]),
      );
      expect(counts(afterInterruption)).toEqual({ projects: 1, summaries: 1, dailyLogs: 2, diaries: 2, sessions: 1 });
      afterInterruption.exec(`DROP TRIGGER interrupt_v10_migration`);
      afterInterruption.close();

      const retried = openDb(path);
      expectMigratedValues(retried);
      retried.close();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
