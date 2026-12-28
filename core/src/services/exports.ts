import { maskOrDrop } from './maskConversationText.mjs';
import type { DB } from '../db/index.js';
import { SCHEMA_VERSION } from '../db/schema.js';
import { sqliteTaipeiDate } from './taipeiDate.js';

export interface BackupExportOptions {
  includeComments: boolean;
  redactSensitiveValues: boolean;
}

export interface RedactedBackupBundle {
  metadata: {
    kind: 'devdiary-redacted-backup';
    exported_at: string;
    schema_version: number;
  };
  projects: Array<Record<string, unknown>>;
  sessions: Array<Record<string, unknown>>;
  token_usage: Array<Record<string, unknown>>;
  daily_logs: Array<Record<string, unknown>>;
  comments: Array<Record<string, unknown>>;
  project_docs: Array<Record<string, unknown>>;
  project_summaries: Array<Record<string, unknown>>;
  project_daily_diaries: Array<Record<string, unknown>>;
}

function redact(value: unknown, enabled: boolean): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return maskOrDrop(value);
  if (Array.isArray(value)) return value.map((item) => redact(item, enabled));
  if (typeof value === 'object') {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([key, item]) => [key, redact(item, enabled)]));
  }
  return value;
}

function rows<T extends Record<string, unknown>>(db: DB, sql: string, ...params: unknown[]): T[] {
  return db.prepare(sql).all(...params) as T[];
}

export function buildRedactedBackupExport(db: DB, opts: BackupExportOptions): RedactedBackupBundle {
  const bundle: RedactedBackupBundle = {
    metadata: {
      kind: 'devdiary-redacted-backup',
      exported_at: new Date().toISOString(),
      schema_version: Number(SCHEMA_VERSION),
    },
    projects: rows(
      db,
      `SELECT id, name, root_path, tracking_status, created_at, last_activity_at,
        detected_agents, ignored, scan_paused, git_repo_detected, git_branch, git_worktree_count
       FROM projects
       ORDER BY id ASC`,
    ),
    sessions: rows(
      db,
      `SELECT id, project_id, agent_name, model, start_time, end_time,
        token_total, token_input, token_cached, token_output, token_reasoning,
        summary, parser_confidence, command, duration, status,
        redacted_log_excerpt, task_count, transcript_length
       FROM sessions
       ORDER BY start_time ASC, id ASC`,
    ),
    token_usage: rows(
      db,
      `SELECT ${sqliteTaipeiDate('start_time')} AS date, project_id, agent_name, model,
        SUM(token_total) AS token_total, SUM(token_input) AS token_input,
        SUM(token_cached) AS token_cached, SUM(token_output) AS token_output,
        SUM(token_reasoning) AS token_reasoning
       FROM sessions
       GROUP BY date, project_id, agent_name, model
       ORDER BY date ASC, project_id ASC, agent_name ASC, model ASC`,
    ),
    daily_logs: rows(
      db,
      `SELECT date, global_summary_ai, global_summary_user, per_project_summary,
        blockers, warnings, fallback_report, summary_status, summary_outcome
       FROM daily_logs
       ORDER BY date ASC`,
    ),
    comments: opts.includeComments
      ? rows(db, `SELECT id, project_id, content, tags, pinned, created_at, updated_at FROM comments ORDER BY created_at ASC, id ASC`)
      : [],
    project_docs: rows(db, `SELECT id, project_id, name, content, updated_at FROM project_docs ORDER BY project_id ASC, id ASC`),
    project_summaries: rows(db, `SELECT project_id, markdown_ai, markdown_user, summary_date, ai_updated_at, user_updated_at FROM project_summaries ORDER BY project_id ASC`),
    project_daily_diaries: rows(db, `SELECT project_id, date, markdown, status,
      CASE WHEN status = 'confirmed' THEN 'confirmed' ELSE outcome END AS outcome,
      fallback_report, created_at, updated_at
      FROM project_daily_diaries ORDER BY date ASC, project_id ASC`),
  };
  return redact(bundle, opts.redactSensitiveValues) as RedactedBackupBundle;
}
