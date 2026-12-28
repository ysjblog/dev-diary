import { afterEach, describe, expect, it } from 'vitest';
import { Duplex } from 'node:stream';
import { IncomingMessage, ServerResponse } from 'node:http';
import type { Socket } from 'node:net';
import type { Express, Request, Response } from 'express';
import { openDb } from '../src/db/index.js';
import { createServer } from '../src/server.js';
import { DailySchedulerRuntime } from '../src/services/dailyScheduler.js';
import { getProjectDetail } from '../src/services/projects.js';
import { updateSettings } from '../src/services/settings.js';

const runtime = () => ({ activeDbPath: ':memory:', projectRoots: [] });
const databases: ReturnType<typeof openDb>[] = [];
afterEach(() => { for (const db of databases.splice(0)) db.close(); });
const good = async () => ({ markdown: '## fixture output', agent_id: 'custom-fixture' as const, fallback_report: null });
function setup() {
  const db = openDb(':memory:'); databases.push(db);
  db.prepare("INSERT INTO projects(id,name,root_path,tracking_status,created_at) VALUES (1,'Fixture','/nonexistent/diary-fixture','active','2026-01-01T00:00:00Z'),(2,'Other','/nonexistent/other-fixture','active','2026-01-01T00:00:00Z')").run();
  updateSettings(db, { default_diary_agent: 'claude-code', daily_scheduler: { enabled: true, run_time_local: '23:40' } }, runtime());
  return db;
}
function activity(db: ReturnType<typeof openDb>, date: string, id = 1) {
  db.prepare("INSERT INTO sessions(project_id,agent_name,model,start_time,source_log_ref) VALUES (?,'fixture','fixture',?,?)").run(id, `${date}T12:00:00Z`, `${id}-${date}`);
}
function counting() {
  const calls = { highlight: 0, diary: 0 };
  const options = {
    globalSummaryAgent: async () => { calls.highlight++; return good(); },
    // Not an option any more: passing it proves nothing calls a diary generator.
    projectSummaryAgent: async () => { calls.diary++; return good(); },
  };
  return { calls, options };
}
async function tick(db: ReturnType<typeof openDb>, at: string, options: object) {
  return new DailySchedulerRuntime(db, runtime, { ...options, leaseNow: () => new Date(at) }).tick(new Date(at));
}
const diaryRows = (db: ReturnType<typeof openDb>) => ({
  diaries: db.prepare('SELECT * FROM project_daily_diaries').all(),
  summaries: db.prepare('SELECT * FROM project_summaries').all(),
});
function oldRows(db: ReturnType<typeof openDb>) {
  db.prepare("INSERT INTO project_daily_diaries(project_id,date,markdown,status,outcome,created_at,updated_at) VALUES (1,'2026-06-30','OLD DIARY','confirmed','confirmed','2026-06-30','2026-06-30')").run();
  db.prepare("INSERT INTO project_summaries(project_id,summary_date,markdown_ai) VALUES (1,'2026-06-30','OLD SUMMARY')").run();
}
async function request(app: Express, path: string, method = 'GET') {
  let output = '';
  const socket = new Duplex({ read() {}, write(chunk, _encoding, callback) { output += chunk.toString(); callback(); } });
  const req = new IncomingMessage(socket as Socket);
  req.method = method; req.url = path;
  req.headers = { host: 'localhost', 'content-type': 'application/json', 'content-length': '2', origin: 'tauri://localhost' };
  const res = new ServerResponse(req);
  res.assignSocket(socket as Socket);
  const finished = new Promise<void>((resolve) => res.on('finish', resolve));
  req.complete = true; req.push('{}'); req.push(null);
  app(req as Request, res as Response, () => { res.statusCode = 404; res.end(); });
  await finished;
  return { status: res.statusCode, body: output.slice(output.indexOf('\r\n\r\n') + 4) };
}

describe('development diary removal', () => {
  it('runs the day with one highlight and no diary call, row or result', async () => {
    const db = setup(); activity(db, '2026-06-30'); activity(db, '2026-06-30', 2);
    const { calls, options } = counting();
    const result = await tick(db, '2026-06-30T15:40:00Z', options);
    expect(result.status).toBe('success');
    expect(calls).toEqual({ highlight: 1, diary: 0 });
    expect(diaryRows(db)).toEqual({ diaries: [], summaries: [] });
    expect(Object.keys(result).filter((key) => /diar|project_(summaries|drafts)/.test(key))).toEqual([]);
    expect(result.telemetry).not.toHaveProperty('project_summaries');
    expect(result.telemetry).not.toHaveProperty('daily_diaries');
  });

  it('retries only the highlight after the back-off', async () => {
    const db = setup(); activity(db, '2026-06-30');
    const first = await tick(db, '2026-06-30T15:40:00Z', { globalSummaryAgent: async () => { throw new Error('fixture'); } });
    expect(first.status).toBe('failed');
    expect(first.error_message).toContain('每日總覽');
    const { calls, options } = counting();
    expect((await tick(db, '2026-06-30T18:39:59Z', options)).status).toBe('skipped');
    expect((await tick(db, '2026-06-30T18:40:00Z', options)).status).toBe('success');
    expect((await tick(db, '2026-06-30T18:41:00Z', options)).status).toBe('skipped');
    expect(calls).toEqual({ highlight: 1, diary: 0 });
  });

  it('refreshes a highlight once when a project becomes active after it was written', async () => {
    const db = setup(); activity(db, '2026-06-30', 2);
    await tick(db, '2026-06-30T15:40:00Z', counting().options);
    activity(db, '2026-06-30');
    const { calls, options } = counting();
    const repaired = await tick(db, '2026-07-01T02:00:00Z', options);
    expect([repaired.status, repaired.date]).toEqual(['success', '2026-06-30']);
    expect((await tick(db, '2026-07-01T03:00:00Z', options)).status).toBe('skipped');
    expect(calls.highlight).toBe(1);
  });

  it('keeps the late project pending when the refresh fails', async () => {
    const db = setup(); activity(db, '2026-06-30', 2);
    await tick(db, '2026-06-30T15:40:00Z', counting().options);
    activity(db, '2026-06-30');
    const failed = await tick(db, '2026-07-01T02:00:00Z', { globalSummaryAgent: async () => { throw new Error('fixture'); } });
    expect(failed.status).toBe('failed');
    const { calls, options } = counting();
    expect((await tick(db, '2026-07-01T05:00:00Z', options)).status).toBe('success');
    expect(calls.highlight).toBe(1);
  });

  it('leaves a day finished before this change alone, even with old or malformed telemetry', async () => {
    for (const telemetry of [null, '{bad json', JSON.stringify({ project_summary_success_ids: [1] })]) {
      const db = setup(); activity(db, '2026-06-30'); activity(db, '2026-06-30', 2);
      db.prepare("INSERT INTO daily_logs(date,global_summary_ai,summary_status,summary_outcome) VALUES ('2026-06-30','old highlight','ai_generated','ai_generated')").run();
      db.prepare("INSERT INTO daily_scheduler_runs(date,owner_instance_id,lease_expires_at,status,started_at,completed_at,telemetry_json) VALUES ('2026-06-30','old','2026-06-30T15:50:00Z','success','2026-06-30T15:40:00Z','2026-06-30T15:41:00Z',?)").run(telemetry);
      const { calls, options } = counting();
      expect((await tick(db, '2026-07-01T02:00:00Z', options)).status).toBe('skipped');
      expect(calls).toEqual({ highlight: 0, diary: 0 });
    }
  });

  it('keeps showing the highlight result of a run recorded before this change', () => {
    const db = setup();
    const counts = { attempted: 1, provider_success: 1, fallback: 0, failed: 0 };
    db.prepare("INSERT INTO daily_scheduler_runs(date,owner_instance_id,lease_expires_at,status,started_at,completed_at,telemetry_json) VALUES ('2026-06-30','old','2026-06-30T15:50:00Z','success','2026-06-30T15:40:00Z','2026-06-30T15:41:00Z',?)").run(JSON.stringify({ configured_provider_id: 'claude-code', actual_agent_ids: [], elapsed_ms: 1, fallback_categories: [], project_summaries: { ...counts, date_only: 0 }, daily_diaries: counts, daily_highlight: { ...counts, skipped: 0 } }));
    expect(new DailySchedulerRuntime(db, runtime).getStatus().last_telemetry?.daily_highlight.provider_success).toBe(1);
  });

  it('answers not found on every removed endpoint and keeps the stored rows', async () => {
    const db = setup(); activity(db, '2026-06-30'); oldRows(db);
    const app = createServer(db, { dbPath: ':memory:', projectRoots: [] });
    const before = diaryRows(db);
    for (const [method, path] of [
      ['PUT', '/api/projects/1/summary'], ['POST', '/api/projects/1/summary/regenerate'], ['POST', '/api/projects/1/summary/accept-draft'],
      ['PUT', '/api/projects/1/diary/2026-06-30'], ['POST', '/api/projects/1/diary/2026-06-30/regenerate'], ['GET', '/api/exports/daily?date=2026-06-30'],
    ]) expect([path, (await request(app, path!, method)).status]).toEqual([path, 404]);
    expect(diaryRows(db)).toEqual(before);
    const backup = await request(app, '/api/exports/backup');
    expect(backup.body).toContain('OLD DIARY');
    expect(backup.body).toContain('OLD SUMMARY');
  });

  it('serves a project without diary or summary fields', () => {
    const db = setup(); activity(db, '2026-06-30'); oldRows(db);
    const detail = getProjectDetail(db, 1, '2026-06-30', { range: '24h' }) as unknown as Record<string, unknown> & { metric_strip: object };
    expect(Object.keys(detail).filter((key) => /^diary$|^summary_|^fallback_report$/.test(key))).toEqual([]);
    expect(Object.keys(detail.metric_strip).filter((key) => key.startsWith('summary'))).toEqual([]);
    expect(JSON.stringify(detail)).not.toContain('OLD ');
  });
});
