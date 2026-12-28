import type { DB } from '../db/index.js';
import { addDays, resolveRange, type ResolvedRange } from '../domain/dateRange.js';
import { normalizeAgentId, agentDisplayName } from '../domain/agents.js';
import type {
  CanonicalAgentId,
  ProjectListItem,
  ProjectDetailSnapshot,
  ProjectMetricStrip,
  ProjectTokenRow,
  ProjectTokenDetail,
  ProjectTokenBreakdownItem,
  ProjectComment,
  ProjectSessionView,
  ProjectDoc,
  RangeKey,
  WorkspaceTrackingStatus,
} from '../domain/types.js';
import { getGitStatusSnapshot } from './gitStatus.js';
import { sqliteTaipeiDate, taipeiDate } from './taipeiDate.js';

const AGENT_ORDER: CanonicalAgentId[] = ['claude-code', 'codex-cli', 'antigravity-cli'];
const ACTIVE_SESSION_WINDOW_DAYS = 5;

export interface ProjectDetailQuery {
  range?: RangeKey;
  customStart?: string | null;
  customEnd?: string | null;
}

/** Bucket a raw agent name into a canonical id or `other`. */
function bucket(agentName: string): CanonicalAgentId | 'other' {
  return normalizeAgentId(agentName) ?? 'other';
}

function displayName(id: CanonicalAgentId | 'other'): string {
  return id === 'other' ? '其他' : agentDisplayName(id);
}

function parseAgents(json: unknown): CanonicalAgentId[] {
  try {
    const v = JSON.parse(String(json ?? '[]'));
    return Array.isArray(v) ? (v as CanonicalAgentId[]) : [];
  } catch {
    return [];
  }
}

function mergeAgents(...sources: unknown[]): CanonicalAgentId[] {
  const seen = new Set<CanonicalAgentId>();
  for (const source of sources) {
    const values = typeof source === 'string' && source.trim().startsWith('[') ? parseAgents(source) : String(source ?? '').split(',');
    for (const value of values) {
      const id = normalizeAgentId(String(value).trim());
      if (id) seen.add(id);
    }
  }
  return AGENT_ORDER.filter((id) => seen.has(id));
}

function deriveTrackingStatus(latestSessionDate: string | null, today: string): WorkspaceTrackingStatus {
  const activeSince = addDays(today, -(ACTIVE_SESSION_WINDOW_DAYS - 1));
  return latestSessionDate && latestSessionDate >= activeSince ? 'active' : 'idle';
}

/** Workspace project list (spec §11 left rail). Excludes ignored projects. */
export function getProjectList(db: DB, today = taipeiDate()): ProjectListItem[] {
  const sessionDate = sqliteTaipeiDate('s.start_time');
  const rows = db
    .prepare(
      `SELECT p.id, p.name, p.root_path, p.tracking_status, p.last_activity_at,
              p.detected_agents, p.git_branch,
              (SELECT GROUP_CONCAT(DISTINCT s.agent_name) FROM sessions s WHERE s.project_id = p.id) AS session_agents,
              (SELECT MAX(${sessionDate}) FROM sessions s WHERE s.project_id = p.id) AS latest_session_date,
              (SELECT COUNT(DISTINCT ${sessionDate}) FROM sessions s WHERE s.project_id = p.id) AS logs_count,
              (SELECT COALESCE(SUM(s.token_total),0) FROM sessions s WHERE s.project_id = p.id) AS token_total
       FROM projects p
       WHERE p.ignored = 0 AND p.presence_status = 'present' AND p.linked_worktree = 0
       ORDER BY p.last_activity_at DESC`,
    )
    .all() as Record<string, unknown>[];
  return rows.map((r) => ({
    id: Number(r.id),
    name: String(r.name),
    root_path: String(r.root_path),
    tracking_status: deriveTrackingStatus((r.latest_session_date as string | null) ?? null, today),
    last_activity_at: (r.last_activity_at as string | null) ?? null,
    detected_agents: mergeAgents(r.detected_agents, r.session_agents),
    git_branch: (r.git_branch as string | null) ?? null,
    logs_count: Number(r.logs_count),
    token_total: Number(r.token_total),
  }));
}

function projectTokenInDateWindow(db: DB, projectId: number, startDate: string | null, endDate: string | null): number {
  if (startDate === null || endDate === null) {
    const row = db
      .prepare(`SELECT COALESCE(SUM(token_total),0) AS t FROM sessions WHERE project_id = ?`)
      .get(projectId) as { t: number };
    return row.t;
  }
  const row = db
    .prepare(
      `SELECT COALESCE(SUM(token_total),0) AS t FROM sessions
       WHERE project_id = ? AND ${sqliteTaipeiDate('start_time')} BETWEEN ? AND ?`,
    )
    .get(projectId, startDate, endDate) as { t: number };
  return row.t;
}

function rangeDateClause(expr: string, resolved: ResolvedRange): { sql: string; params: string[] } {
  if (!resolved.start_date || !resolved.end_date) return { sql: '', params: [] };
  return { sql: ` AND ${expr} BETWEEN ? AND ?`, params: [resolved.start_date, resolved.end_date] };
}

function projectTokenInRange(db: DB, projectId: number, resolved: ResolvedRange): number {
  const clause = rangeDateClause(sqliteTaipeiDate('start_time'), resolved);
  const row = db
    .prepare(`SELECT COALESCE(SUM(token_total),0) AS t FROM sessions WHERE project_id = ?${clause.sql}`)
    .get(projectId, ...clause.params) as { t: number };
  return row.t;
}

function projectSessionCountInRange(db: DB, projectId: number, resolved: ResolvedRange): number {
  const clause = rangeDateClause(sqliteTaipeiDate('start_time'), resolved);
  const row = db
    .prepare(`SELECT COUNT(*) AS c FROM sessions WHERE project_id = ?${clause.sql}`)
    .get(projectId, ...clause.params) as { c: number };
  return row.c;
}

function buildMetricStrip(db: DB, projectId: number, today: string, resolved: ResolvedRange): ProjectMetricStrip {
  const sessionCount = (
    db.prepare(`SELECT COUNT(*) AS c FROM sessions WHERE project_id = ?`).get(projectId) as { c: number }
  ).c;
  return {
    token_today: projectTokenInDateWindow(db, projectId, today, today),
    token_week: projectTokenInDateWindow(db, projectId, addDays(today, -6), today),
    token_month: projectTokenInDateWindow(db, projectId, addDays(today, -29), today),
    token_all: projectTokenInDateWindow(db, projectId, null, null),
    range_token_total: projectTokenInRange(db, projectId, resolved),
    range_session_count: projectSessionCountInRange(db, projectId, resolved),
    session_count: sessionCount,
  };
}

function buildTokenDetail(db: DB, projectId: number, resolved: ResolvedRange): ProjectTokenDetail {
  // One row per (date, agent), summing models. Cost is intentionally absent (v1 Non-Goal).
  const dateExpr = sqliteTaipeiDate('start_time');
  const dateClause = rangeDateClause(dateExpr, resolved);
  const rows = db
    .prepare(
      `SELECT ${dateExpr} AS date, agent_name,
              SUM(token_input) AS token_input,
              SUM(token_output) AS token_output,
              SUM(token_total) AS token_total
       FROM sessions WHERE project_id = ?
       ${dateClause.sql}
       GROUP BY date, agent_name
       ORDER BY date DESC, agent_name ASC`,
    )
    .all(projectId, ...dateClause.params) as {
    date: string;
    agent_name: string;
    token_input: number;
    token_output: number;
    token_total: number;
  }[];

  const detailRows: ProjectTokenRow[] = rows.map((r) => {
    const id = bucket(r.agent_name);
    return {
      id: `${r.date}-${id}`,
      date: r.date,
      agent_id: id,
      agent_name: displayName(id),
      token_input: r.token_input,
      token_output: r.token_output,
      token_total: r.token_total,
    };
  });

  const byAgentMap = new Map<string, number>();
  for (const r of detailRows) {
    byAgentMap.set(r.agent_name, (byAgentMap.get(r.agent_name) ?? 0) + r.token_total);
  }
  const by_agent: ProjectTokenBreakdownItem[] = [...byAgentMap.entries()]
    .map(([key, token_total]) => ({ key, token_total }))
    .sort((a, b) => b.token_total - a.token_total);

  const modelRows = db
    .prepare(
      `SELECT model, SUM(token_total) AS token_total FROM sessions
       WHERE project_id = ?${dateClause.sql} GROUP BY model ORDER BY token_total DESC`,
    )
    .all(projectId, ...dateClause.params) as { model: string; token_total: number }[];
  const by_model: ProjectTokenBreakdownItem[] = modelRows.map((r) => ({ key: r.model, token_total: r.token_total }));

  return { rows: detailRows, by_agent, by_model };
}

function buildSessions(db: DB, projectId: number, resolved: ResolvedRange): ProjectSessionView[] {
  const clause = rangeDateClause(sqliteTaipeiDate('start_time'), resolved);
  const rows = db
    .prepare(
      `SELECT id, command, agent_name, start_time, duration, token_total, status,
              COALESCE(summary, redacted_log_excerpt) AS excerpt,
              source_log_ref
       FROM sessions WHERE project_id = ?${clause.sql}
       ORDER BY start_time DESC, id DESC
       LIMIT 50`,
    )
    .all(projectId, ...clause.params) as Record<string, unknown>[];
  return rows.map((r) => ({
    id: Number(r.id),
    command: (r.command as string | null) ?? null,
    agent_name: bucket(String(r.agent_name)),
    start_time: String(r.start_time),
    duration: (r.duration as number | null) ?? null,
    token_total: Number(r.token_total),
    status: String(r.status),
    excerpt: (r.excerpt as string | null) ?? null,
    source_log_ref: (r.source_log_ref as string | null) ?? null,
  }));
}

function buildComments(db: DB, projectId: number): ProjectComment[] {
  const rows = db
    .prepare(
      `SELECT id, content, tags, pinned, created_at, updated_at FROM comments
       WHERE project_id = ? ORDER BY pinned DESC, created_at DESC, id DESC`,
    )
    .all(projectId) as Record<string, unknown>[];
  return rows.map((r) => {
    let tags: string[] = [];
    try {
      const v = JSON.parse(String(r.tags ?? '[]'));
      if (Array.isArray(v)) tags = v.map(String);
    } catch {
      tags = [];
    }
    return {
      id: Number(r.id),
      content: String(r.content),
      tags,
      pinned: !!r.pinned,
      created_at: String(r.created_at),
      updated_at: String(r.updated_at),
    };
  });
}

function buildDocs(db: DB, projectId: number): ProjectDoc[] {
  const rows = db
    .prepare(`SELECT id, project_id, name, content, updated_at FROM project_docs WHERE project_id = ? ORDER BY updated_at DESC, name ASC`)
    .all(projectId) as Record<string, unknown>[];
  return rows.map((r) => ({
    id: Number(r.id),
    project_id: Number(r.project_id),
    name: String(r.name),
    content: String(r.content ?? ''),
    updated_at: String(r.updated_at),
  }));
}

/**
 * Build one read-only Workspace snapshot for a selected project (spec §11).
 * Returns null when the project does not exist or is ignored (caller maps to 404).
 */
export function getProjectDetail(
  db: DB,
  projectId: number,
  today: string,
  query: ProjectDetailQuery = {},
): ProjectDetailSnapshot | null {
  const resolved = resolveRange(query.range ?? 'all', today, query.customStart ?? null, query.customEnd ?? null);
  const p = db
    .prepare(
      `SELECT id, name, root_path, tracking_status, detected_agents, last_activity_at, git_branch,
              (SELECT MAX(${sqliteTaipeiDate('s.start_time')}) FROM sessions s WHERE s.project_id = projects.id) AS latest_session_date
       FROM projects WHERE id = ? AND ignored = 0 AND presence_status = 'present' AND linked_worktree = 0`,
    )
    .get(projectId) as Record<string, unknown> | undefined;
  if (!p) return null;

  return {
    range_key: resolved.range_key,
    start_date: resolved.start_date,
    end_date: resolved.end_date,
    project: {
      id: Number(p.id),
      name: String(p.name),
      root_path: String(p.root_path),
      tracking_status: deriveTrackingStatus((p.latest_session_date as string | null) ?? null, today),
      detected_agents: parseAgents(p.detected_agents),
      last_activity_at: (p.last_activity_at as string | null) ?? null,
      git_branch: (p.git_branch as string | null) ?? null,
    },
    metric_strip: buildMetricStrip(db, projectId, today, resolved),
    token_detail: buildTokenDetail(db, projectId, resolved),
    sessions: buildSessions(db, projectId, resolved),
    comments: buildComments(db, projectId),
    docs: buildDocs(db, projectId),
    git_status: getGitStatusSnapshot(
      { project_id: projectId, root_path: String(p.root_path) },
      { startDate: resolved.start_date, endDate: resolved.end_date },
    ),
    captured_at: new Date().toISOString(),
  };
}
