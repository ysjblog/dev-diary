import type { DB } from '../../src/db/index.js';

/** Seed completed historical highlights for tests that exercise only current-day work. */
export function completeHighlightHistory(db: DB, beforeDate: string): void {
  db.prepare(`INSERT OR IGNORE INTO daily_logs(date,global_summary_ai,summary_status,summary_outcome) SELECT DISTINCT date(start_time,'+8 hours'),'fixture completed highlight','ai_generated','ai_generated' FROM sessions WHERE date(start_time,'+8 hours') < ?`).run(beforeDate);
  db.prepare(`UPDATE daily_logs SET summary_outcome='ai_generated',global_summary_ai='fixture completed highlight',fallback_report=NULL WHERE date < ?`).run(beforeDate);
}
