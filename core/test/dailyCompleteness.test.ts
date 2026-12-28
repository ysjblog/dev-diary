import { afterEach, describe, expect, it } from 'vitest';
import { openDb } from '../src/db/index.js';
import { DailySchedulerRuntime } from '../src/services/dailyScheduler.js';
import { DEFAULT_DAILY_HIGHLIGHT_PROMPT, updateSettings } from '../src/services/settings.js';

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
function activity(db: ReturnType<typeof openDb>, date: string, id=1) {
  db.prepare("INSERT INTO sessions(project_id,agent_name,model,start_time,source_log_ref) VALUES (?,'fixture','fixture',?,?)").run(id,`${date}T12:00:00Z`,`${id}-${date}`);
}
function scheduler(db: ReturnType<typeof openDb>, now: string, options: Record<string, unknown> = {}) {
  return new DailySchedulerRuntime(db, runtime, { globalSummaryAgent: good, leaseNow: () => new Date(now), ...options });
}
function highlight(db: ReturnType<typeof openDb>, date: string) { return db.prepare('SELECT * FROM daily_logs WHERE date=?').get(date) as any; }

describe('daily completeness repair', () => {
  it('does not replay a successful highlight on a later tick after progress fails', async () => {
    const db=setup(); activity(db,'2026-06-30'); updateSettings(db,{daily_scheduler:{run_time_local:'12:00'}},runtime());
    let highlights=0,progress=0;
    const opts={progressReader:async()=>{},progressRefresh:async()=>{progress++;throw new Error('progress failure');},globalSummaryAgent:async()=>{highlights++;return good();}};
    const first=await scheduler(db,'2026-06-30T04:00:00Z',opts).tick(new Date('2026-06-30T04:00:00Z'));
    expect(progress).toBeGreaterThan(0); expect(first.status).toBe('success'); expect(highlights).toBe(1);
    const saved=highlight(db,'2026-06-30');
    const later=await scheduler(db,'2026-06-30T07:00:00Z',opts).tick(new Date('2026-06-30T07:00:00Z'));
    expect(later.status).toBe('skipped'); expect(highlights).toBe(1); expect(highlight(db,'2026-06-30')).toEqual(saved);
  });
  it('uses three sections in default, effective retry and fallback prompts', async () => {
    const db=setup();activity(db,'2026-06-30');const prompts:string[]=[];
    const result=await scheduler(db,'2026-06-30T15:40:00Z',{globalSummaryAgent:async(p:string)=>{prompts.push(p);return {markdown:'',agent_id:'fixture',fallback_report:null};}}).runNow({force:true,now:new Date('2026-06-30T15:40:00Z')});
    expect(prompts).toHaveLength(2);
    for(const p of [DEFAULT_DAILY_HIGHLIGHT_PROMPT,...prompts]) { expect(p).not.toMatch(/四個|四行/);expect(p).toContain('### 達成');expect(p).toContain('### 阻礙');expect(p).toContain('### 下一步'); }
    const row=db.prepare('SELECT global_summary_ai FROM daily_logs').get() as any;
    expect(row.global_summary_ai.match(/^### /gm)).toHaveLength(3);expect(row.global_summary_ai).not.toContain('解決：');expect(result.status).toBe('failed');
  });
  it('retries a failed highlight only after the durable cooldown', async () => {
    const db=setup();activity(db,'2026-06-30');let highlights=0;
    const first=await scheduler(db,'2026-06-30T15:40:00Z',{globalSummaryAgent:async()=>{throw new Error('fixture failure');}}).tick(new Date('2026-06-30T15:40:00Z'));
    expect(first.status).toBe('failed');
    const options={globalSummaryAgent:async()=>{highlights++;return good();}};
    expect((await scheduler(db,'2026-06-30T18:39:59Z',options).tick(new Date('2026-06-30T18:39:59Z'))).status).toBe('skipped');expect(highlights).toBe(0);
    const retry=await scheduler(db,'2026-06-30T18:40:00Z',options).tick(new Date('2026-06-30T18:40:00Z'));
    expect(retry.status).toBe('success');expect(highlights).toBe(1);
    expect((await scheduler(db,'2026-06-30T18:41:00Z',options).tick(new Date('2026-06-30T18:41:00Z'))).status).toBe('skipped');
  });
  it('refreshes the highlight once when a project becomes active late', async () => {
    const db=setup();activity(db,'2026-06-30',2);
    await scheduler(db,'2026-06-30T15:40:00Z').tick(new Date('2026-06-30T15:40:00Z'));
    activity(db,'2026-06-30');let calls=0;
    const opts={globalSummaryAgent:async()=>{calls++;return good();}};
    const result=await scheduler(db,'2026-07-01T02:00:00Z',opts).tick(new Date('2026-07-01T02:00:00Z'));
    expect(result.date).toBe('2026-06-30');expect(result.status).toBe('success');expect(calls).toBe(1);
    expect((await scheduler(db,'2026-07-01T03:00:00Z',opts).tick(new Date('2026-07-01T03:00:00Z'))).status).toBe('skipped');
  });
  it('recovers missing days newest-first up to the 30th day, never the 31st, one date per tick', async () => {
    const db=setup();activity(db,'2026-06-01');activity(db,'2026-06-02');activity(db,'2026-06-03');
    const result=await scheduler(db,'2026-07-02T02:00:00Z').tick(new Date('2026-07-02T02:00:00Z'));
    expect(result.date).toBe('2026-06-03');expect(result.status).toBe('success');expect(highlight(db,'2026-06-01')).toBeUndefined();expect(highlight(db,'2026-06-02')).toBeUndefined();
    const second=await scheduler(db,'2026-07-02T02:01:00Z').tick(new Date('2026-07-02T02:01:00Z'));
    expect(second.date).toBe('2026-06-02');expect(second.status).toBe('success');expect(highlight(db,'2026-06-01')).toBeUndefined();
    const third=await scheduler(db,'2026-07-02T02:02:00Z').tick(new Date('2026-07-02T02:02:00Z'));
    expect(third.status).toBe('skipped');expect(highlight(db,'2026-06-01')).toBeUndefined();
  });
  it('preserves a manual highlight written during provider generation', async () => {
    const db=setup();activity(db,'2026-06-30');
    const result=await scheduler(db,'2026-07-01T02:00:00Z',{globalSummaryAgent:async()=>{
      db.prepare("INSERT INTO daily_logs(date,global_summary_user,summary_status,summary_outcome) VALUES ('2026-06-30','manual','confirmed','confirmed')").run();return good();
    }}).tick(new Date('2026-07-01T02:00:00Z'));
    expect(result.status).toBe('success');expect(highlight(db,'2026-06-30').global_summary_user).toBe('manual');expect(highlight(db,'2026-06-30').summary_status).toBe('confirmed');
  });
  it('retains highlight refresh intent when the refresh fails first, then succeeds', async () => {
    const db=setup();activity(db,'2026-06-30',2);
    await scheduler(db,'2026-06-30T15:40:00Z').tick(new Date('2026-06-30T15:40:00Z'));
    activity(db,'2026-06-30');
    await scheduler(db,'2026-07-01T02:00:00Z',{globalSummaryAgent:async()=>{throw new Error('fixture');}}).tick(new Date('2026-07-01T02:00:00Z'));
    const checkpoint=JSON.parse((db.prepare('SELECT telemetry_json FROM daily_scheduler_runs').get() as any).telemetry_json);
    expect(checkpoint.highlight_refresh_pending).toBe(true);
    let highlights=0;
    const result=await scheduler(db,'2026-07-01T05:00:00Z',{globalSummaryAgent:async()=>{highlights++;return good();}}).tick(new Date('2026-07-01T05:00:00Z'));
    expect(result.status).toBe('success');expect(highlights).toBe(1);expect(result.telemetry.highlight_refresh_pending).toBe(false);
  });
  it('expired interrupted lease preserves the pending refresh', async () => {
    const db=setup();activity(db,'2026-06-30',2);
    await scheduler(db,'2026-06-30T15:40:00Z').tick(new Date('2026-06-30T15:40:00Z'));
    activity(db,'2026-06-30');
    const interrupted=await scheduler(db,'2026-07-01T02:00:00Z',{globalSummaryAgent:async()=>{
      db.prepare("UPDATE daily_scheduler_runs SET lease_expires_at='2026-07-01T01:00:00Z'").run();return good();
    }}).tick(new Date('2026-07-01T02:00:00Z'));
    expect(interrupted.status).toBe('failed');
    const row=db.prepare('SELECT status,telemetry_json FROM daily_scheduler_runs').get() as any;
    expect(row.status).toBe('running');expect(JSON.parse(row.telemetry_json).highlight_refresh_pending).toBe(true);
    let highlights=0;
    const recovered=await scheduler(db,'2026-07-01T03:00:00Z',{globalSummaryAgent:async()=>{highlights++;return good();}}).tick(new Date('2026-07-01T03:00:00Z'));
    expect(recovered.status).toBe('success');expect(highlights).toBe(1);
  });
  it('disabled AI fallback converges across restarts and becomes eligible after re-enable', async () => {
    const db=setup();activity(db,'2026-06-30');updateSettings(db,{default_diary_agent:null},runtime());
    const disabled={globalSummaryAgent:null};
    expect((await scheduler(db,'2026-07-01T02:00:00Z',disabled).tick(new Date('2026-07-01T02:00:00Z'))).status).toBe('success');
    const saved=highlight(db,'2026-06-30');
    for(const time of ['2026-07-01T03:00:00Z','2026-07-01T04:00:00Z']) expect((await scheduler(db,time,disabled).tick(new Date(time))).status).toBe('skipped');
    expect(highlight(db,'2026-06-30')).toEqual(saved);
    updateSettings(db,{default_diary_agent:'claude-code'},runtime());
    expect((await scheduler(db,'2026-07-01T05:00:00Z').tick(new Date('2026-07-01T05:00:00Z'))).status).toBe('success');
    expect(highlight(db,'2026-06-30').summary_outcome).toBe('ai_generated');
  });
  it.each(['{bad json', JSON.stringify({project_summaries:{attempted:1},daily_diaries:{attempted:1},daily_highlight:{attempted:1,provider_success:1,fallback:0,failed:0,skipped:0}})])('leaves a successful highlight alone when stored telemetry is old or unreadable: %s', async raw => {
    const db=setup();activity(db,'2026-06-30');updateSettings(db,{daily_scheduler:{run_time_local:'12:00'}},runtime());
    await scheduler(db,'2026-06-30T04:00:00Z').tick(new Date('2026-06-30T04:00:00Z'));
    db.prepare('UPDATE daily_scheduler_runs SET telemetry_json=?').run(raw);
    activity(db,'2026-06-30',2);let calls=0;
    const opts={globalSummaryAgent:async()=>{calls++;return good();}};
    expect(()=>scheduler(db,'2026-06-30T05:00:00Z',opts).getStatus()).not.toThrow();
    expect((await scheduler(db,'2026-06-30T05:00:00Z',opts).tick(new Date('2026-06-30T05:00:00Z'))).status).toBe('skipped');
    expect(calls).toBe(0);
  });
  it('excludes projects first created after the historical target day', async () => {
    const db=setup();activity(db,'2026-06-30');db.prepare("UPDATE projects SET created_at='2026-07-01T00:00:00Z' WHERE id=1").run();
    expect((await scheduler(db,'2026-07-01T02:00:00Z').tick(new Date('2026-07-01T02:00:00Z'))).status).toBe('skipped');
  });
});
