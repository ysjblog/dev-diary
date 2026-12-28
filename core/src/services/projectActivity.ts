import type { DB } from '../db/index.js';
import { sqliteTaipeiDate } from './taipeiDate.js';
// The session alias must be s; the three placeholders are the same Taipei date.
export const sessionActiveOnDateSql = `(${sqliteTaipeiDate('s.start_time')} = ? OR EXISTS (SELECT 1 FROM progress_turns t WHERE t.session_id = s.id AND t.is_work = 1 AND (${sqliteTaipeiDate('t.started_at')} = ? OR ${sqliteTaipeiDate('t.ended_at')} = ?)))`;
export function projectActivityOnDate(db: DB, projectId: number, date: string): boolean {
  return Boolean(db.prepare(`SELECT 1 FROM sessions s WHERE s.project_id = ? AND ${sessionActiveOnDateSql} LIMIT 1`).get(projectId, date, date, date));
}
