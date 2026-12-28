import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import Database from 'better-sqlite3';
import { SCHEMA_SQL, SCHEMA_VERSION } from './schema.js';
import { restateTokenHistory } from './tokenAccounting.js';

export type DB = Database.Database;
export const SQLITE_BUSY_TIMEOUT_MS = 5_000;

function ensureSchemaPatches(db: DB, shouldBackfillOutcomes: boolean): void {
  const sessionColumns = db.prepare(`PRAGMA table_info(sessions)`).all() as Array<{ name: string }>;
  if (!sessionColumns.some((column) => column.name === 'title')) {
    db.prepare(`ALTER TABLE sessions ADD COLUMN title TEXT`).run();
  }
  if (!sessionColumns.some((column) => column.name === 'token_basis')) {
    db.prepare(`ALTER TABLE sessions ADD COLUMN token_basis TEXT NOT NULL DEFAULT 'measured' CHECK (token_basis IN ('measured','estimated'))`).run();
  }
  const claudeResumeColumns = db.prepare(`PRAGMA table_info(claude_resume_targets)`).all() as Array<{ name: string }>;
  if (!claudeResumeColumns.some((column) => column.name === 'last_checked_at_ms')) {
    db.prepare(`ALTER TABLE claude_resume_targets ADD COLUMN last_checked_at_ms INTEGER`).run();
  }
  if (!claudeResumeColumns.some((column) => column.name === 'reset_estimated')) {
    db.prepare(`ALTER TABLE claude_resume_targets ADD COLUMN reset_estimated INTEGER NOT NULL DEFAULT 0`).run();
  }
  for (const [name, ddl] of [
    ['quota_probe_state', 'TEXT'], ['quota_probe_at_ms', 'INTEGER'],
    ['dispatch_count', 'INTEGER NOT NULL DEFAULT 0'], ['last_outcome', 'TEXT'],
  ] as const) {
    if (!claudeResumeColumns.some((column) => column.name === name)) db.prepare(`ALTER TABLE claude_resume_targets ADD COLUMN ${name} ${ddl}`).run();
  }
  const claudeStateColumns = db.prepare(`PRAGMA table_info(claude_resume_state)`).all() as Array<{ name: string }>;
  if (!claudeStateColumns.some((column) => column.name === 'cli_login_state')) {
    db.prepare(`ALTER TABLE claude_resume_state ADD COLUMN cli_login_state TEXT NOT NULL DEFAULT 'unknown'`).run();
  }
  if (!claudeStateColumns.some((column) => column.name === 'cli_checked_at_ms')) {
    db.prepare(`ALTER TABLE claude_resume_state ADD COLUMN cli_checked_at_ms INTEGER`).run();
  }
  const projectColumns = db.prepare(`PRAGMA table_info(projects)`).all() as Array<{ name: string }>;
  if (!projectColumns.some((column) => column.name === 'presence_status')) {
    db.prepare(`ALTER TABLE projects ADD COLUMN presence_status TEXT NOT NULL DEFAULT 'present' CHECK (presence_status IN ('present','missing'))`).run();
  }
  if (!projectColumns.some((column) => column.name === 'missing_check_count')) {
    db.prepare(`ALTER TABLE projects ADD COLUMN missing_check_count INTEGER NOT NULL DEFAULT 0`).run();
  }
  if (!projectColumns.some((column) => column.name === 'last_presence_check_at')) {
    db.prepare(`ALTER TABLE projects ADD COLUMN last_presence_check_at TEXT`).run();
  }
  if (!projectColumns.some((column) => column.name === 'linked_worktree')) {
    db.prepare(`ALTER TABLE projects ADD COLUMN linked_worktree INTEGER NOT NULL DEFAULT 0`).run();
  }
  if (!projectColumns.some((column) => column.name === 'progress_tree_clean_at')) {
    db.prepare(`ALTER TABLE projects ADD COLUMN progress_tree_clean_at TEXT`).run();
  }
  const progressTurnColumns = db.prepare(`PRAGMA table_info(progress_turns)`).all() as Array<{ name: string }>;
  if (!progressTurnColumns.some((column) => column.name === 'code_edited_known_at')) {
    db.prepare(`ALTER TABLE progress_turns ADD COLUMN code_edited_known_at TEXT`).run();
    // Where the edit record was readable, the recorded edit time came from a file tool and is certain.
    db.prepare(`UPDATE progress_turns SET code_edited_known_at=code_edited_at WHERE edit_state='known' AND code_edited_at IS NOT NULL`).run();
  }
  // Stored turns have no file record until their transcript is read again (extractor revision 8).
  if (!progressTurnColumns.some((column) => column.name === 'edited_files_json')) {
    db.prepare(`ALTER TABLE progress_turns ADD COLUMN edited_files_json TEXT`).run();
  }
  const progressCommitColumns = db.prepare(`PRAGMA table_info(progress_commits)`).all() as Array<{ name: string }>;
  if (!progressCommitColumns.some((column) => column.name === 'files_json')) {
    db.prepare(`ALTER TABLE progress_commits ADD COLUMN files_json TEXT`).run();
  }
  if (!progressCommitColumns.some((column) => column.name === 'authored_at')) {
    db.prepare(`ALTER TABLE progress_commits ADD COLUMN authored_at TEXT`).run();
  }
  const schedulerColumns = db.prepare(`PRAGMA table_info(daily_scheduler_runs)`).all() as Array<{ name: string }>;
  if (!schedulerColumns.some((column) => column.name === 'lease_generation')) {
    db.prepare(`ALTER TABLE daily_scheduler_runs ADD COLUMN lease_generation INTEGER NOT NULL DEFAULT 1`).run();
  }
  if (!schedulerColumns.some((column) => column.name === 'telemetry_json')) {
    db.prepare(`ALTER TABLE daily_scheduler_runs ADD COLUMN telemetry_json TEXT`).run();
  }
  const summaryColumns = db.prepare(`PRAGMA table_info(project_summaries)`).all() as Array<{ name: string }>;
  if (!summaryColumns.some((column) => column.name === 'summary_date')) {
    db.prepare(`ALTER TABLE project_summaries ADD COLUMN summary_date TEXT`).run();
  }
  const dailyLogColumns = db.prepare(`PRAGMA table_info(daily_logs)`).all() as Array<{ name: string }>;
  if (!dailyLogColumns.some((column) => column.name === 'summary_outcome')) {
    db.prepare(`ALTER TABLE daily_logs ADD COLUMN summary_outcome TEXT NOT NULL DEFAULT 'pending'`).run();
    if (shouldBackfillOutcomes) {
      db.prepare(`UPDATE daily_logs SET summary_outcome = CASE
        WHEN summary_status = 'confirmed' THEN 'confirmed'
        WHEN fallback_report = 'no_active_session' THEN 'no_active_session'
        WHEN fallback_report IS NOT NULL THEN 'deterministic_fallback'
        WHEN summary_status = 'ai_generated' THEN 'ai_generated'
        ELSE 'pending'
      END`).run();
    }
  } else if (shouldBackfillOutcomes) {
    db.prepare(`UPDATE daily_logs SET summary_outcome = CASE
      WHEN summary_status = 'confirmed' THEN 'confirmed'
      WHEN fallback_report = 'no_active_session' THEN 'no_active_session'
      WHEN fallback_report IS NOT NULL THEN 'deterministic_fallback'
      WHEN summary_status = 'ai_generated' THEN 'ai_generated'
      ELSE 'pending'
    END`).run();
  }
  const diaryColumns = db.prepare(`PRAGMA table_info(project_daily_diaries)`).all() as Array<{ name: string }>;
  if (!diaryColumns.some((column) => column.name === 'outcome')) {
    db.prepare(`ALTER TABLE project_daily_diaries ADD COLUMN outcome TEXT NOT NULL DEFAULT 'ai_generated'`).run();
    if (shouldBackfillOutcomes) {
      db.prepare(`UPDATE project_daily_diaries SET outcome = CASE
        WHEN status = 'confirmed' THEN 'confirmed'
        WHEN fallback_report = 'no_active_session' THEN 'no_active_session'
        WHEN fallback_report IS NOT NULL THEN 'deterministic_fallback'
        ELSE 'ai_generated'
      END`).run();
    }
  } else if (shouldBackfillOutcomes) {
    db.prepare(`UPDATE project_daily_diaries SET outcome = CASE
      WHEN status = 'confirmed' THEN 'confirmed'
      WHEN fallback_report = 'no_active_session' THEN 'no_active_session'
      WHEN fallback_report IS NOT NULL THEN 'deterministic_fallback'
      ELSE 'ai_generated'
    END`).run();
  }
}

function migrateLegacyCodexDesktopResumeSettings(db: DB): void {
  if (db.prepare(`SELECT 1 FROM schema_meta WHERE key='codex_desktop_resume_migration'`).get()) return;
  db.transaction(() => {
    const row = db.prepare(`SELECT value FROM app_settings WHERE key='core'`).get() as { value: string } | undefined;
    let state = 'ready';
    if (row) {
      try {
        const parsed: unknown = JSON.parse(row.value);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && Object.hasOwn(parsed, 'codex_desktop_resume')) {
          delete (parsed as Record<string, unknown>).codex_desktop_resume;
          db.prepare(`UPDATE app_settings SET value=? WHERE key='core'`).run(JSON.stringify(parsed));
          state = 'legacy_reregistration_required';
        }
      } catch {
        // Malformed settings remain untouched; the ordinary settings recovery owns that data.
      }
    }
    db.prepare(`INSERT INTO schema_meta (key,value) VALUES ('codex_desktop_resume_migration',?)`).run(state);
  }).immediate();
}

/**
 * Open a DevDiary SQLite database and ensure the schema exists.
 * Pass ':memory:' for tests, or an absolute file path for the app data folder.
 */
export function openDb(path: string): DB {
  if (path !== ':memory:') {
    mkdirSync(dirname(path), { recursive: true });
  }
  const db = new Database(path);
  try {
    db.pragma('foreign_keys = ON');
    if (path !== ':memory:') db.pragma('journal_mode = WAL');
    db.pragma(`busy_timeout = ${SQLITE_BUSY_TIMEOUT_MS}`);
    db.transaction(() => {
      db.exec(SCHEMA_SQL);
      const schemaVersion = db.prepare(`SELECT value FROM schema_meta WHERE key='schema_version'`).get() as { value?: string } | undefined;
      const currentVersion = schemaVersion?.value === undefined ? 0 : Number(schemaVersion.value);
      if (Number.isInteger(currentVersion) && currentVersion > Number(SCHEMA_VERSION)) {
        throw new Error('database_schema_newer_than_core');
      }
      // Outcome backfill belongs to the pre-11 upgrades; rerunning it on 11+ would rewrite legacy rows.
      ensureSchemaPatches(db, !Number.isInteger(currentVersion) || currentVersion < 11);
      migrateLegacyCodexDesktopResumeSettings(db);
      if (!(currentVersion >= 13)) restateTokenHistory(db);
      db.prepare(
        `INSERT INTO schema_meta (key, value) VALUES ('schema_version', ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      ).run(SCHEMA_VERSION);
    }).immediate();
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

/**
 * The LaunchAgent is a data worker, not a schema owner. It may open only a
 * database that Core has already initialized and migrated to the exact current
 * contract; failed checks close the unchanged file before any write pragma or
 * migration is run.
 */
export function openBackgroundDb(path: string): DB {
  if (path === ':memory:') return openDb(path);
  let db: DB | null = null;
  try {
    db = new Database(path, { fileMustExist: true });
    const schemaVersion = db.prepare(`SELECT value FROM schema_meta WHERE key='schema_version'`).get() as { value?: unknown } | undefined;
    const resumeMigration = db.prepare(`SELECT value FROM schema_meta WHERE key='codex_desktop_resume_migration'`).get() as { value?: unknown } | undefined;
    if (schemaVersion?.value !== SCHEMA_VERSION || typeof resumeMigration?.value !== 'string') {
      throw new Error('background_database_requires_core_initialization');
    }
    for (const table of ['session_token_legacy','progress_turns','progress_items','progress_sources','progress_leases','progress_item_turns','progress_item_events','progress_commits','progress_look_back_runs','progress_look_backs','codex_resume_consumed_evidence','codex_resume_inventory','codex_resume_pre_registration_pending','codex_resume_registration_warnings','claude_desktop_relaunch_runs','claude_desktop_relaunch_state']) {
      if (!db.prepare('SELECT 1 FROM sqlite_master WHERE type=\'table\' AND name=?').get(table)) throw new Error('background_database_requires_core_initialization');
    }
    const sessionColumns = db.prepare(`PRAGMA table_info(sessions)`).all() as Array<{ name: string }>;
    if (!sessionColumns.some((column) => column.name === 'title') || !sessionColumns.some((column) => column.name === 'token_basis')) {
      throw new Error('background_database_requires_core_initialization');
    }
    const summaryColumns = db.prepare(`PRAGMA table_info(project_summaries)`).all() as Array<{ name: string }>;
    if (!summaryColumns.some((column) => column.name === 'summary_date')) {
      throw new Error('background_database_requires_core_initialization');
    }
    const dailyLogColumns = db.prepare(`PRAGMA table_info(daily_logs)`).all() as Array<{ name: string }>;
    const diaryColumns = db.prepare(`PRAGMA table_info(project_daily_diaries)`).all() as Array<{ name: string }>;
    if (!dailyLogColumns.some((column) => column.name === 'summary_outcome') || !diaryColumns.some((column) => column.name === 'outcome')) {
      throw new Error('background_database_requires_core_initialization');
    }
    const projectColumns = db.prepare(`PRAGMA table_info(projects)`).all() as Array<{ name: string }>;
    if (!projectColumns.some((column) => column.name === 'linked_worktree') || !projectColumns.some((column) => column.name === 'progress_tree_clean_at')) {
      throw new Error('background_database_requires_core_initialization');
    }
    const progressTurnColumns = db.prepare(`PRAGMA table_info(progress_turns)`).all() as Array<{ name: string }>;
    if (!progressTurnColumns.some((column) => column.name === 'code_edited_known_at') || !progressTurnColumns.some((column) => column.name === 'edited_files_json')) {
      throw new Error('background_database_requires_core_initialization');
    }
    const progressCommitColumns = db.prepare(`PRAGMA table_info(progress_commits)`).all() as Array<{ name: string }>;
    if (!progressCommitColumns.some((column) => column.name === 'files_json') || !progressCommitColumns.some((column) => column.name === 'authored_at')) {
      throw new Error('background_database_requires_core_initialization');
    }
    if (!db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'project_worktrees'`).get()) {
      throw new Error('background_database_requires_core_initialization');
    }
    db.pragma('foreign_keys = ON');
    db.pragma(`busy_timeout = ${SQLITE_BUSY_TIMEOUT_MS}`);
    return db;
  } catch (error) {
    db?.close();
    if (error instanceof Error && error.message === 'background_database_requires_core_initialization') throw error;
    throw new Error('background_database_requires_core_initialization');
  }
}
