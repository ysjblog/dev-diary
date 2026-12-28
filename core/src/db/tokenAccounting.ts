import type { DB } from './index.js';
import { sqliteTaipeiDate } from '../services/taipeiDate.js';

const PARTS = ['token_total', 'token_input', 'token_cached', 'token_output', 'token_reasoning'];

/** Makes daily usage of one project and agent equal its sessions, by Taipei date and model. Call inside a transaction. */
export function rebuildTokenUsage(db: DB, projectId: number, agentName: string): void {
  db.prepare('DELETE FROM token_usage WHERE project_id = ? AND agent_name = ?').run(projectId, agentName);
  db.prepare(`INSERT INTO token_usage (date, project_id, agent_name, model, ${PARTS.join(', ')})
    SELECT ${sqliteTaipeiDate('start_time')}, project_id, agent_name, model, ${PARTS.map((part) => `SUM(${part})`).join(', ')}
    FROM sessions WHERE project_id = ? AND agent_name = ? AND ${sqliteTaipeiDate('start_time')} IS NOT NULL GROUP BY 1, model`).run(projectId, agentName);
}

/**
 * Schema 13: earlier versions counted repeated Claude Code rows and overlapping
 * Codex parts several times. Codex parts convert directly. Claude Code sessions
 * are scaled by the ratios measured on 142 sessions (2026-05 to 2026-10) whose
 * transcripts still existed; see openspec change correct-token-accounting.
 * Values stay 'estimated' until a scan reads the transcript again.
 */
export function restateTokenHistory(db: DB): void {
  db.exec(`
    INSERT OR IGNORE INTO session_token_legacy (session_id, ${PARTS.join(', ')})
      SELECT id, ${PARTS.join(', ')} FROM sessions WHERE agent_name IN ('claude-code', 'codex-cli');
    UPDATE sessions SET token_basis = 'estimated', token_input = MAX(0, token_input - token_cached), token_output = MAX(0, token_output - token_reasoning)
      WHERE agent_name = 'codex-cli';
    UPDATE sessions SET token_basis = 'estimated', token_input = CAST(ROUND(token_input * 0.329) AS INTEGER),
      token_cached = CAST(ROUND(token_cached * 0.507) AS INTEGER), token_output = CAST(ROUND(token_output * 0.461) AS INTEGER)
      WHERE agent_name = 'claude-code';
    UPDATE sessions SET token_total = token_input + token_cached + token_output + token_reasoning WHERE token_basis = 'estimated';
    DELETE FROM log_file_scan_cache WHERE agent_name IN ('claude-code', 'claude-code-v2', 'claude-code-v3', 'codex-cli', 'codex-cli-v2');
  `);
  const pairs = db.prepare(`SELECT DISTINCT project_id, agent_name FROM sessions WHERE token_basis = 'estimated'`).all() as Array<{ project_id: number; agent_name: string }>;
  for (const pair of pairs) rebuildTokenUsage(db, pair.project_id, pair.agent_name);
}
