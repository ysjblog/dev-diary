import { describe, expect, it, vi } from 'vitest';
import { openDb } from '../src/db/index.js';
import { seedDatabase } from '../src/db/seed.js';
import { projectActivityOnDate, sessionActiveOnDateSql } from '../src/services/projectActivity.js';
import { DailySchedulerRuntime } from '../src/services/dailyScheduler.js';
import { updateSettings } from '../src/services/settings.js';

const date = '2026-06-30';
describe('scheduler progress integration', () => {
  it('counts work turns on their Taipei start or end date, but not non-work turns', () => {
    const db = openDb(':memory:');
    seedDatabase(db, { today: date, days: 2, seed: 1337 });
    const session = db.prepare("INSERT INTO sessions(project_id,agent_name,model,start_time,source_log_ref) VALUES(1,'test','test','2026-06-28T00:00:00Z','test://cross')").run().lastInsertRowid;
    db.prepare("INSERT INTO progress_turns(session_id,turn_key,started_at,ended_at,text_state,finished,edit_state,origin_key,is_work) VALUES(?,'1','2026-06-29T16:00:00Z','2026-06-30T16:00:00Z','ok',1,'known','cross',1)").run(session);
    expect(projectActivityOnDate(db, 1, '2026-06-30')).toBe(true);
    expect(projectActivityOnDate(db, 1, '2026-07-01')).toBe(true);
    db.prepare("UPDATE progress_turns SET is_work=0 WHERE origin_key='cross'").run();
    expect(projectActivityOnDate(db, 1, '2026-07-01')).toBe(false);
    db.close();
  });
  it('runs an injected reader and stores progress counts', async () => {
    const db = openDb(':memory:');
    seedDatabase(db, { today: date, days: 2, seed: 1337 });
    let called = 0;
    const scheduler = new DailySchedulerRuntime(db, () => ({ activeDbPath: ':memory:', projectRoots: [] }), {
      progressReader: async () => { called++; }, globalSummaryAgent: null,
    });
    const result = await scheduler.runNow({ force: true, now: new Date('2026-06-30T12:00:00Z') });
    expect(called).toBe(1);
    expect(result.telemetry.progress).toMatchObject({ attempted: 0, provider_success: 0, failed: 0 });
    expect(scheduler.getStatus().last_telemetry?.progress).toEqual(result.telemetry.progress);
    db.close();
  });
});

describe('scheduler lease and failure isolation', () => {
  it('keeps conversation text out of scheduler failures and persisted diagnostics', async () => {
    const db=openDb(':memory:'); seedDatabase(db,{today:date,days:2,seed:1337}); const secret='SCHEDULER_CONVERSATION_SECRET_987';
    const session=db.prepare('SELECT id FROM sessions WHERE project_id=1 LIMIT 1').get() as {id:number};
    db.prepare("INSERT INTO progress_turns(session_id,turn_key,started_at,request_text,text_state,finished,edit_state,origin_key,is_work) VALUES(?,'secret','2026-06-30T01:00:00Z',?,'ok',1,'known','secret',1)").run(session.id,secret);
    const logs=[vi.spyOn(console,'log').mockImplementation(()=>{}),vi.spyOn(console,'warn').mockImplementation(()=>{}),vi.spyOn(console,'error').mockImplementation(()=>{}),vi.spyOn(process.stderr,'write').mockImplementation(()=>true)];
    try { const scheduler=new DailySchedulerRuntime(db,()=>({activeDbPath:':memory:',projectRoots:[]}),{progressReader:async()=>{throw Error(secret);},progressRefresh:async()=>{throw Error(secret);},globalSummaryAgent:null});
      const result=await scheduler.runNow({force:true,now:new Date('2026-06-30T12:00:00Z')}); expect(JSON.stringify(result)).not.toContain(secret); expect(JSON.stringify(db.prepare('SELECT * FROM daily_scheduler_runs').all())).not.toContain(secret); expect(JSON.stringify(logs.flatMap(s=>s.mock.calls))).not.toContain(secret);
    } finally {logs.forEach(s=>s.mockRestore());db.close();}
  });
  it('continues the highlight after reader and progress failures', async () => {
    const db = openDb(':memory:');
    seedDatabase(db, { today: date, days: 2, seed: 1337 });
    let progressCalls = 0;
    const scheduler = new DailySchedulerRuntime(db, () => ({ activeDbPath: ':memory:', projectRoots: [] }), {
      progressReader: async () => { throw new Error('reader failed'); },
      progressRefresh: async () => { progressCalls++; throw new Error('provider failed'); },
      globalSummaryAgent: null,
    });
    const result = await scheduler.runNow({ force: true, now: new Date('2026-06-30T12:00:00Z') });
    expect(progressCalls).toBeGreaterThan(0);
    expect(result.telemetry.progress?.failed).toBe(0);
    expect(result.telemetry.progress?.attempted).toBe(0);
    expect(result.daily_log_updated).toBe(true);
    db.close();
  });
  it('aborts after lease loss during reading and does not call progress', async () => {
    const db = openDb(':memory:');
    seedDatabase(db, { today: date, days: 2, seed: 1337 });
    let progressCalls = 0;
    const scheduler = new DailySchedulerRuntime(db, () => ({ activeDbPath: ':memory:', projectRoots: [] }), {
      progressReader: async () => { db.prepare("UPDATE daily_scheduler_runs SET owner_instance_id='other' WHERE date=?").run(date); },
      progressRefresh: async () => { progressCalls++; throw new Error('unexpected'); },
      globalSummaryAgent: null,
    });
    const result = await scheduler.runNow({ force: true, now: new Date('2026-06-30T12:00:00Z') });
    expect(result.status).toBe('failed');
    expect(progressCalls).toBe(0);
    expect(result.daily_log_updated).toBe(false);
    db.close();
  });
  it('signals a reader still running when lease renewal fails', async () => {
    vi.useFakeTimers();
    const db = openDb(':memory:'); seedDatabase(db, { today: date, days: 2, seed: 1337 });
    let ready!: () => void; const started = new Promise<void>(resolve => { ready = resolve; });
    let signalled = false, calls = 0;
    const scheduler = new DailySchedulerRuntime(db, () => ({ activeDbPath: ':memory:', projectRoots: [] }), {
      progressReader: ({ signal }) => new Promise((_, reject) => { signal.addEventListener('abort', () => { signalled = true; reject(signal.reason); }, { once: true }); ready(); }),
      progressRefresh: async () => { calls++; throw new Error('unexpected'); }, globalSummaryAgent: null,
    });
    try {
      const running = scheduler.runNow({ force: true, now: new Date('2026-06-30T12:00:00Z') });
      await started; db.prepare("UPDATE daily_scheduler_runs SET owner_instance_id='other' WHERE date=?").run(date);
      await vi.advanceTimersByTimeAsync(30_000);
      expect((await running).status).toBe('failed'); expect(signalled).toBe(true); expect(calls).toBe(0);
    } finally { vi.useRealTimers(); db.close(); }
  });
});

describe('scheduler progress boundaries', () => {
  it('uses the same activity fixture for project selection, repair, summaries and highlight session counts', async () => {
    const db=openDb(':memory:'); seedDatabase(db,{today:date,days:2,seed:1337}); db.exec('DELETE FROM sessions; DELETE FROM project_daily_diaries; DELETE FROM daily_logs');
    db.exec("INSERT INTO sessions(id,project_id,agent_name,model,start_time,source_log_ref,token_total) VALUES (101,1,'test','m','2026-06-29T12:00:00Z','test://work',100),(102,1,'test','m','2026-06-29T12:00:00Z','test://nonwork',200),(103,1,'test','m','2026-06-30T01:00:00Z','test://start',300); INSERT INTO progress_turns(session_id,turn_key,started_at,text_state,finished,edit_state,origin_key,is_work) VALUES (101,'work','2026-06-30T01:00:00Z','ok',1,'known','work',1),(102,'nonwork','2026-06-30T01:00:00Z','ok',1,'known','nonwork',0)");
    let highlight='',refreshes:number[]=[];
    const scheduler=new DailySchedulerRuntime(db,()=>({activeDbPath:':memory:',projectRoots:[]}),{progressReader:async()=>{},progressRefresh:async(_db,id)=>{refreshes.push(id);return {attempted:0,provider_success:0,failed:0,skipped_no_consent:0,skipped_no_turns:0,turns_remaining:0,reason:null,reason_detail:null,stop_provider:null};},globalSummaryAgent:async prompt=>{highlight=prompt;return {markdown:'highlight',agent_id:'custom-fixture',fallback_report:null};}});
    try {expect(projectActivityOnDate(db,1,date)).toBe(true); expect(db.prepare(`SELECT id FROM sessions s WHERE project_id=1 AND ${sessionActiveOnDateSql} ORDER BY id`).all(date,date,date)).toEqual([{id:101},{id:103}]);
      expect((scheduler as any).completeness(date,true).incomplete).toBe(true);
      await scheduler.runNow({force:true,now:new Date('2026-06-30T12:00:00Z')}); expect(refreshes).toContain(1); expect(highlight).toMatch(/"sessions":\s*2/); expect(highlight).toMatch(/"tokens":\s*400/);
    } finally {db.close();}
  });
  it.each(['quota', 'auth'] as const)('stops subsequent project refreshes on %s', async stop => {
    const db = openDb(':memory:'); seedDatabase(db, { today: date, days: 2, seed: 1337 });
    db.exec("INSERT INTO sessions(project_id,agent_name,model,start_time,source_log_ref) VALUES(1,'test','test','2026-06-30T01:00:00Z','test://stop1'),(2,'test','test','2026-06-30T01:00:00Z','test://stop2')");
    expect([1, 2].every(id => projectActivityOnDate(db, id, date))).toBe(true);
    let calls = 0;
    const scheduler = new DailySchedulerRuntime(db, () => ({ activeDbPath: ':memory:', projectRoots: [] }), {
      progressReader: async () => {}, progressRefresh: async () => { calls++; return { attempted: 1, provider_success: 0, failed: 1, skipped_no_consent: 0, skipped_no_turns: 0, turns_remaining: 1, reason: `provider_${stop}`, reason_detail:null, stop_provider: stop }; },
      globalSummaryAgent: null,
    });
    const result = await scheduler.runNow({ force: true, now: new Date('2026-06-30T12:00:00Z') });
    expect(calls).toBe(1); expect(result.telemetry.progress).toMatchObject({ attempted: 1, failed: 1 }); db.close();
  });
  it.each([true, false])('groups only for same-day repair (recovery=%s)', async recovery => {
    const db = openDb(':memory:'); seedDatabase(db, { today: date, days: 2, seed: 1337 });
    db.prepare('UPDATE projects SET root_path=? WHERE id=1').run(process.cwd());
    db.exec("INSERT INTO progress_items(project_id,title,grouping,auto_status,created_at,updated_at) VALUES(1,'kept','user','done','t','t')");
    if (recovery) db.prepare('DELETE FROM daily_logs WHERE date=?').run(date);
    let calls = 0;
    const scheduler = new DailySchedulerRuntime(db, () => ({ activeDbPath: ':memory:', projectRoots: [] }), { progressReader: async () => {}, progressRefresh: async () => { calls++; throw new Error('unexpected'); }, globalSummaryAgent: null });
    if (!recovery) await scheduler.runNow({ force: true, now: new Date('2026-06-30T12:00:00Z') });
    calls = 0;
    if (!recovery) db.prepare("UPDATE daily_scheduler_runs SET status='failed', error='database is locked', completed_at='2026-06-30T00:00:00Z' WHERE date=?").run(date);
    const result = await (scheduler as any).runDate(date, new Date('2026-06-30T12:01:00Z'), { force: true }, recovery, true);
    expect(result.status).not.toBe('skipped'); expect(result.daily_log_updated).toBe(true);
    if (recovery) expect(calls).toBe(0); else expect(calls).toBeGreaterThan(0);
    expect(db.prepare('SELECT title, auto_status FROM progress_items').get()).toEqual({ title: 'kept', auto_status: 'in_progress' }); db.close();
  });
  it('recalculates activity after reading and includes a midnight-crossing session in the highlight', async () => {
    const db = openDb(':memory:'); seedDatabase(db, { today: date, days: 2, seed: 1337 });
    db.exec("DELETE FROM sessions; DELETE FROM project_daily_diaries; DELETE FROM daily_logs");
    const session = db.prepare("INSERT INTO sessions(project_id,agent_name,model,start_time,source_log_ref,command,token_total) VALUES(1,'test','test','2026-06-29T12:00:00Z','test://midnight','crossing session',123)").run().lastInsertRowid;
    let prompt = '';
    const scheduler = new DailySchedulerRuntime(db, () => ({ activeDbPath: ':memory:', projectRoots: [] }), {
      progressReader: async () => { db.prepare("INSERT INTO progress_turns(session_id,turn_key,started_at,text_state,finished,edit_state,origin_key,is_work) VALUES(?,'1','2026-06-29T16:10:00Z','ok',1,'known','midnight',1)").run(session); },
      progressRefresh: async () => ({ attempted: 0, provider_success: 0, failed: 0, skipped_no_consent: 0, skipped_no_turns: 0, turns_remaining: 0, reason: null, reason_detail:null, stop_provider: null }),
      globalSummaryAgent: async value => { prompt = value; return { markdown: '## highlight', agent_id: 'custom-fixture', fallback_report: null }; },
    });
    await scheduler.runNow({ force: true, now: new Date('2026-06-30T12:00:00Z') });
    expect(prompt).not.toContain('crossing session'); expect(prompt).toMatch(/"sessions":\s*1/); expect(prompt).toMatch(/"tokens":\s*123/); db.close();
  });
  it('repairs a previously inactive highlight when the reader discovers work', async () => {
    const db = openDb(':memory:'); seedDatabase(db, { today: date, days: 2, seed: 1337 });
    db.exec('DELETE FROM sessions; DELETE FROM project_daily_diaries; DELETE FROM daily_logs');
    const session = db.prepare("INSERT INTO sessions(project_id,agent_name,model,start_time,source_log_ref) VALUES(1,'test','test','2026-06-29T12:00:00Z','test://late')").run().lastInsertRowid;
    let readWork = false;
    const scheduler = new DailySchedulerRuntime(db, () => ({ activeDbPath: ':memory:', projectRoots: [] }), {
      progressReader: async () => { if (readWork) db.prepare("INSERT INTO progress_turns(session_id,turn_key,started_at,text_state,finished,edit_state,origin_key,is_work) VALUES(?,'1','2026-06-29T16:10:00Z','ok',1,'known','late',1)").run(session); },
      globalSummaryAgent: null,
    });
    await scheduler.runNow({ force: true, now: new Date('2026-06-30T12:00:00Z') });
    expect(db.prepare('SELECT summary_outcome FROM daily_logs WHERE date=?').get(date)).toEqual({ summary_outcome: 'no_active_session' });
    db.prepare("UPDATE daily_scheduler_runs SET status='failed', error='database is locked' WHERE date=?").run(date);
    readWork = true;
    const result = await (scheduler as any).runDate(date, new Date('2026-06-30T12:01:00Z'), { force: true }, true, false);
    expect(result.status).not.toBe('skipped'); expect(result.daily_log_updated).toBe(true);
    expect(result.daily_highlight_updated).toBe(1);
    expect(db.prepare('SELECT summary_outcome FROM daily_logs WHERE date=?').get(date)).toEqual({ summary_outcome: 'deterministic_fallback' }); db.close();
  });
});

describe('look-back after the daily run', () => {
  const evening = new Date('2026-06-30T15:00:00Z');
  const setup = (extra = {}) => {
    const db = openDb(':memory:'); seedDatabase(db, { today: date, days: 2, seed: 1337 });
    const lookBack = vi.fn(async () => ({ started: true, reason: null, counts: {} as never }));
    const scheduler = new DailySchedulerRuntime(db, () => ({ activeDbPath: ':memory:', projectRoots: [] }), {
      progressReader: async () => {}, progressLookBack: lookBack,
      globalSummaryAgent: async () => ({ markdown: '## b', agent_id: 'custom-fixture', fallback_report: null }), ...extra,
    });
    updateSettings(db, { daily_scheduler: { enabled: true, run_time_local: '22:00' } }, { activeDbPath: ':memory:', projectRoots: [] });
    db.prepare('DELETE FROM daily_scheduler_runs WHERE date=?').run(date);
    return { db, scheduler, lookBack };
  };
  it('runs once, after the automatic run released its lease, with the date and shutdown signal', async () => {
    const stop = new AbortController(); const { db, scheduler, lookBack } = setup({ shutdownSignal: stop.signal });
    lookBack.mockImplementation((async (inner: typeof db) => {
      expect(inner.inTransaction).toBe(false);
      expect(inner.prepare('SELECT status FROM daily_scheduler_runs WHERE date=?').get(date)).toEqual({ status: 'success' });
    }) as never);
    expect((await scheduler.tick(evening)).status).toBe('success'); await scheduler.tick(evening);
    expect(lookBack).toHaveBeenCalledTimes(1);
    expect(lookBack).toHaveBeenCalledWith(db, expect.objectContaining({ date, signal: stop.signal })); db.close();
  });
  it('does not run after recovering an earlier day or after a manual run', async () => {
    const { db, scheduler, lookBack } = setup();
    db.prepare("DELETE FROM daily_logs WHERE date='2026-06-29'").run();
    const recovered = await scheduler.tick(new Date('2026-06-30T03:00:00Z')); expect(recovered.status).toBe('success'); expect(recovered.date < date).toBe(true);
    expect((await scheduler.runNow({ force: true, now: evening })).status).toBe('success');
    expect(lookBack).not.toHaveBeenCalled(); db.close();
  });
  it('keeps the daily result when the look-back fails', async () => {
    const { db, scheduler, lookBack } = setup(); lookBack.mockRejectedValue(new Error('broken'));
    expect((await scheduler.tick(evening)).status).toBe('success'); expect(lookBack).toHaveBeenCalledTimes(1);
    expect(scheduler.getStatus().last_status).toBe('success'); db.close();
  });
  it.each([{ status: 'failed', telemetry: {} }, { status: 'skipped', telemetry: {} }, { status: 'success', telemetry: { ai_gave_up: true } }])('does not run after %j', async outcome => {
    const { db, scheduler, lookBack } = setup(); vi.spyOn(scheduler as never as { runDate: () => unknown }, 'runDate').mockResolvedValue(outcome as never);
    await scheduler.tick(evening); expect(lookBack).not.toHaveBeenCalled(); db.close();
  });
});
