/** Synthetic loopback-only acceptance runtime. Never opens the user's database or a real provider. */
import { openDb } from '../../src/db/index.js';
import { createServer } from '../../src/server.js';
import { DailySchedulerRuntime } from '../../src/services/dailyScheduler.js';
import { updateSettings } from '../../src/services/settings.js';

const db = openDb(':memory:');
const runtime = () => ({ activeDbPath: ':memory:', projectRoots: [] });
let now = new Date('2026-06-30T15:40:00Z');
let failHighlight = false;
const calls: Array<{ surface: string }> = [];
const good = () => ({ markdown: '## Fixture\n### 達成\n- Fixture done\n### 阻礙\n- None\n### 下一步\n- Verify', agent_id: 'custom-fixture' as const, fallback_report: null });
const scheduler = new DailySchedulerRuntime(db, runtime, {
  now: () => now,
  leaseNow: () => now,
  globalSummaryAgent: async () => {
    calls.push({ surface: 'highlight' });
    if (failHighlight) throw new Error('synthetic highlight failure');
    return good();
  },
});
const app = createServer(db, { dbPath: ':memory:', projectRoots: [], dailyScheduler: scheduler });
function activity(project: number, date = '2026-06-30') {
  db.prepare("INSERT INTO sessions(project_id,agent_name,model,start_time,source_log_ref) VALUES (?,'fixture','fixture',?,?)").run(project, `${date}T12:00:00Z`, `${project}-${date}`);
}
app.post('/fixture/setup', async (req, res) => {
  for (const table of ['sessions', 'project_summaries', 'project_daily_diaries', 'daily_logs', 'daily_scheduler_runs', 'kanban_cards', 'projects', 'app_settings']) db.prepare(`DELETE FROM ${table}`).run();
  calls.length = 0; failHighlight = false; now = new Date('2026-06-30T15:40:00Z');
  db.prepare("INSERT INTO projects(id,name,root_path,tracking_status,created_at) VALUES (1,'Fixture','/nonexistent/diary-fixture','active','2026-01-01T00:00:00Z'),(2,'Other','/nonexistent/other-fixture','active','2026-01-01T00:00:00Z')").run();
  updateSettings(db, { default_diary_agent: 'claude-code', daily_scheduler: { enabled: true, run_time_local: '23:40' } }, runtime());
  const scenario = req.body?.scenario;
  if (scenario === 'late') {
    activity(2); await scheduler.tick(now); activity(1); calls.length = 0;
  } else if (scenario === 'older') {
    activity(1, '2026-06-02'); activity(2, '2026-06-01');
  } else if (scenario === 'partial') {
    activity(1); failHighlight = true;
  } else { res.status(400).json({ error: 'unknown_fixture' }); return; }
  res.json({ ready: true, scope: 'synthetic-in-memory-no-provider' });
});
app.post('/fixture/tick', async (req, res) => {
  const parsed = new Date(req.body?.now);
  if (!Number.isFinite(parsed.getTime())) { res.status(400).json({ error: 'invalid_fixture_time' }); return; }
  now = parsed;
  if (typeof req.body?.failHighlight === 'boolean') failHighlight = req.body.failHighlight;
  res.json(await scheduler.tick(now));
});
app.get('/fixture/state', (_req, res) => res.json({
  calls, runs: db.prepare('SELECT date,status,telemetry_json FROM daily_scheduler_runs ORDER BY date').all(),
  highlights: db.prepare('SELECT * FROM daily_logs ORDER BY date').all(),
}));
const server = app.listen(0, '127.0.0.1', () => {
  const address = server.address();
  if (address && typeof address !== 'string') process.stdout.write(`fixture_url=http://127.0.0.1:${address.port}\n`);
});
process.once('SIGTERM', () => { server.close(); db.close(); process.exit(0); });
