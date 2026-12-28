import { completeHighlightHistory } from './support/completeHighlightHistory.js';
import { afterEach, describe, expect, it } from 'vitest';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { antigravityFailure, antigravityTimeoutFailure, classifyDiaryAgentFailure, createAntigravityPromptRunner } from '../src/services/diaryAgent.js';
import { AntigravitySessionGate } from '../src/services/antigravitySession.js';
import { openDb } from '../src/db/index.js';
import { seedDatabase } from '../src/db/seed.js';
import { getSettings, updateCanonicalAgentSources, updateSettings } from '../src/services/settings.js';
import { createAntigravityProbe } from '../src/services/antigravitySession.js';
import { DailySchedulerRuntime } from '../src/services/dailyScheduler.js';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
const runtime = () => ({ activeDbPath: ':memory:', projectRoots: [] });
function setup() {
  const db = openDb(':memory:');
  seedDatabase(db, { today: '2026-06-30', days: 3, seed: 1337 });
  completeHighlightHistory(db, '2026-06-30');
  updateSettings(db, { default_diary_agent: 'claude-code', daily_scheduler: { enabled: true, run_time_local: '23:40' } }, runtime());
  return db;
}
const good = async () => ({ markdown: '## recovered', agent_id: 'custom-fixture' as const, fallback_report: null });
function failedRow(db: ReturnType<typeof setup>, date: string, completed: string | null, error = 'AI_PROVIDER_UNAVAILABLE: fixture') {
  db.prepare(`INSERT OR REPLACE INTO daily_scheduler_runs(date,owner_instance_id,lease_expires_at,status,started_at,completed_at,error) VALUES (?,'old',?,'failed',?,?,?)`).run(date, completed ?? '', completed ?? '', completed, error);
}
function fixture(source: string) {
  const root = mkdtempSync(join(tmpdir(), 'provider-recovery-')); roots.push(root);
  const path = join(root, 'agy'); writeFileSync(path, '#!/usr/bin/env node\n' + source); chmodSync(path, 0o700);
  return { cliPath: path, runDir: root, homeDir: root, execTimeoutMs: 10000 };
}

describe('provider recovery', () => {
  it('automatic Gemini discovers current IDs through a real child process', async () => {
    const run = createAntigravityPromptRunner({ ...fixture(`const a=process.argv.slice(2); process.stdout.write(a[0]==='models' ? 'claude-other\\tOther\\ngemini-9.9-flash-high\\tGemini\\ngemini-9.8-low\\tGemini\\n' : JSON.stringify(a));`), model: 'Auto (Gemini)' });
    const args = JSON.parse(await run('fixture'));
    expect(args[args.indexOf('--model') + 1]).toBe('gemini-9.9-flash-high');
    expect(args.slice(0, 2)).toEqual(['--sandbox', '--disable-slash-commands']);
  }, 15000);

  it.each(['', 'claude-only\tClaude', 'gemini-bad;command\tFake', '--gemini-option\tFake'])('invalid catalog never starts generation: %s', async catalog => {
    let generations = 0;
    const run = createAntigravityPromptRunner({ model: 'Auto (Gemini)', execFileImpl: async (_f, args) => {
      if (args[0] === 'models') return { stdout: catalog, stderr: '' };
      generations++; return { stdout: 'wrong family', stderr: '' };
    }});
    await expect(run('fixture')).rejects.toThrow(/Gemini/);
    expect(generations).toBe(0);
  });

  it('quota wins over incidental auth errors and never exposes raw output', async () => {
    const run = createAntigravityPromptRunner({ ...fixture(`process.stderr.write('You are not logged into Antigravity. RESOURCE_EXHAUSTED: Individual quota reached. secret_fixture_value'); process.exit(1);`), model: 'Default (CLI config)' });
    await expect(run('fixture')).rejects.toThrow(/額度/);
    await expect(run('fixture')).rejects.not.toThrow(/secret_fixture_value|尚未登入/);
  }, 15000);

  it('unknown subprocess error remains safe and is not called auth failure', async () => {
    const run = createAntigravityPromptRunner({ ...fixture(`process.stderr.write('secret_fixture_value');process.exit(1);`), model: 'Default (CLI config)' });
    await expect(run('fixture')).rejects.toThrow('Antigravity CLI exited unsuccessfully');
  }, 15000);

  it('does not open the auth latch for quota, timeout, empty output, or unrelated failures', async () => {
    const timeout = Object.assign(new Error('command timed out'), { code: 'ETIMEDOUT' });
    const scenarios = [
      { name: 'quota', result: { stdout: '', stderr: 'RESOURCE_EXHAUSTED: quota exceeded' } },
      { name: 'timeout', error: timeout },
      { name: 'empty output', result: { stdout: '   ', stderr: '' } },
      { name: 'unrelated failure', error: new Error('provider unavailable') },
    ];

    for (const scenario of scenarios) {
      const runDir = mkdtempSync(join(tmpdir(), 'provider-recovery-latch-'));
      roots.push(runDir);
      let authFailures = 0;
      const run = createAntigravityPromptRunner({
        cliPath: join(runDir, 'fake-agy'),
        runDir,
        homeDir: runDir,
        model: 'Default (CLI config)',
        execFileImpl: async () => {
          if ('error' in scenario) throw scenario.error;
          return scenario.result;
        },
      });

      try {
        await run('fixture', { onAntigravityAuthFailure: () => { authFailures += 1; } });
      } catch {
        // A provider failure can reject the runner; the auth latch must stay closed.
      }
      expect(authFailures, scenario.name).toBe(0);
    }
  });

  it('classifies not-logged-in wording consistently while quota keeps priority', async () => {
    expect(classifyDiaryAgentFailure(new Error('NOT LOGGED IN: fixture'))).toBe('auth');
    expect(antigravityFailure('not logged in fixture_secret').message).toContain('尚未登入');
    expect(antigravityFailure('Please sign in to continue fixture_secret').message).toContain('尚未登入');
    expect(antigravityFailure('not logged in RESOURCE_EXHAUSTED quota exceeded').message).toContain('額度');
  });

  it('keeps process timeout classification stable while honoring captured auth and quota diagnostics', () => {
    const auth = antigravityTimeoutFailure('Please sign in to continue fixture_secret');
    expect(classifyDiaryAgentFailure(auth)).toBe('auth');
    expect(auth.message).toContain('尚未登入');
    expect(auth.message).not.toContain('fixture_secret');

    const quota = antigravityTimeoutFailure('Please sign in to continue RESOURCE_EXHAUSTED quota exceeded fixture_secret');
    expect(classifyDiaryAgentFailure(quota)).toBe('quota');
    expect(quota.message).toContain('額度');
    expect(quota.message).not.toContain('fixture_secret');

    const unknown = antigravityTimeoutFailure('unrelated provider output fixture_secret');
    expect(classifyDiaryAgentFailure(unknown)).toBe('timeout');
    expect(unknown.message).not.toContain('fixture_secret');
  });

  it('reports a generation auth failure and suppresses later runner calls', async () => {
    let calls = 0;
    let authFailures = 0;
    let suppressed = false;
    const run = createAntigravityPromptRunner({ model: 'Auto (Gemini)', execFileImpl: async (_f, args) => {
      calls += 1;
      if (args[0] === 'models') return { stdout: 'gemini-9.9-fixture\tGemini\n', stderr: '' };
      return { stdout: '', stderr: 'not logged in fixture_secret' };
    }});
    const context = {
      shouldSkipAntigravity: () => suppressed,
      onAntigravityAuthFailure: () => { authFailures += 1; suppressed = true; },
    };
    await expect(run('fixture', context)).rejects.toThrow(/尚未登入/);
    const firstCallCount = calls;
    await expect(run('fixture', context)).rejects.toThrow(/尚未登入/);
    expect(authFailures).toBe(1);
    expect(calls).toBe(firstCallCount);
  });

  it('classifies auth diagnostics captured before a child timeout', async () => {
    const runDir = mkdtempSync(join(tmpdir(), 'provider-recovery-timeout-')); roots.push(runDir);
    const cliPath = join(runDir, 'agy');
    const readyPath = join(runDir, 'diagnostic-written');
    writeFileSync(cliPath, `#!/usr/bin/env node
process.stderr.write('Please sign in to continue fixture_secret', () => {
  require('node:fs').writeFileSync(${JSON.stringify(readyPath)}, 'ready');
});
setTimeout(() => {}, 10_000);
`);
    chmodSync(cliPath, 0o700);
    let authFailures = 0;
    const run = createAntigravityPromptRunner({
      cliPath,
      runDir,
      homeDir: runDir,
      model: 'Default (CLI config)',
      execTimeoutMs: 5000,
    });
    const execution = run('fixture', { onAntigravityAuthFailure: () => { authFailures += 1; } })
      .then(() => null, (value: unknown) => value);
    const readyDeadline = Date.now() + 4000;
    while (!existsSync(readyPath) && Date.now() < readyDeadline) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(existsSync(readyPath)).toBe(true);
    const error = await execution;
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain('尚未登入');
    expect((error as Error).message).not.toContain('fixture_secret');
    expect(authFailures).toBe(1);
  }, 15_000);

  it('keeps a child timeout without captured diagnostics classified as timeout', async () => {
    const runDir = mkdtempSync(join(tmpdir(), 'provider-recovery-timeout-empty-')); roots.push(runDir);
    const cliPath = join(runDir, 'agy');
    writeFileSync(cliPath, '#!/usr/bin/env node\nsetTimeout(() => {}, 10_000);\n');
    chmodSync(cliPath, 0o700);
    const run = createAntigravityPromptRunner({ cliPath, runDir, homeDir: runDir, model: 'Default (CLI config)', execTimeoutMs: 100 });
    const error = await run('fixture').then(() => null, value => value);
    expect(error).toBeInstanceOf(Error);
    expect(classifyDiaryAgentFailure(error)).toBe('timeout');
    expect((error as Error).message).toContain('逾時');
  }, 5_000);

  it('does not open the auth latch when the caller aborts the child process', async () => {
    const runDir = mkdtempSync(join(tmpdir(), 'provider-recovery-abort-')); roots.push(runDir);
    const cliPath = join(runDir, 'agy');
    const readyPath = join(runDir, 'diagnostic-written');
    writeFileSync(cliPath, `#!/usr/bin/env node
process.stderr.write('Please sign in to continue fixture_secret', () => {
  require('node:fs').writeFileSync(${JSON.stringify(readyPath)}, 'ready');
});
setTimeout(() => {}, 10_000);
`);
    chmodSync(cliPath, 0o700);
    const controller = new AbortController();
    let authFailures = 0;
    const run = createAntigravityPromptRunner({ cliPath, runDir, homeDir: runDir, model: 'Default (CLI config)', execTimeoutMs: 5000 });
    const execution = run('fixture', {
      signal: controller.signal,
      onAntigravityAuthFailure: () => { authFailures += 1; },
    }).then(() => null, value => value);
    const readyDeadline = Date.now() + 4000;
    while (!existsSync(readyPath) && Date.now() < readyDeadline) await new Promise(resolve => setTimeout(resolve, 20));
    expect(existsSync(readyPath)).toBe(true);
    controller.abort();
    const error = await execution;
    expect(classifyDiaryAgentFailure(error)).toBe('timeout');
    expect((error as Error).message).not.toContain('fixture_secret');
    expect(authFailures).toBe(0);
  }, 7_000);

  it('records generation auth in the gate cooldown without affecting another gate', async () => {
    const gate = new AntigravitySessionGate({ cooldownMs: 60_000 });
    const otherGate = new AntigravitySessionGate({ cooldownMs: 60_000 });
    gate.recordAuthFailure(1000);
    let probes = 0;
    const probe = async () => { probes += 1; return { healthy: true, detail: 'ok' }; };
    expect(await gate.ensureHealthy(2000, probe)).toMatchObject({ healthy: false, probed: false });
    expect(await otherGate.ensureHealthy(2000, probe)).toMatchObject({ healthy: true, probed: true });
    expect(probes).toBe(1);
    expect(await gate.ensureHealthy(62_000, probe)).toMatchObject({ healthy: true, probed: true });
  });

  it('quota in scheduler preflight preserves content and does not block the next health probe', async () => {
    const db = setup();
    const root = mkdtempSync(join(tmpdir(), 'provider-recovery-preflight-')); roots.push(root);
    const modeFile = join(root, 'mode');
    const callsFile = join(root, 'calls');
    const cliPath = join(root, 'agy');
    writeFileSync(modeFile, 'quota');
    writeFileSync(callsFile, '');
    writeFileSync(cliPath, `#!/usr/bin/env node
const fs = require('node:fs');
fs.appendFileSync(${JSON.stringify(callsFile)}, 'probe\\n');
if (fs.readFileSync(${JSON.stringify(modeFile)}, 'utf8') === 'quota') {
  process.stderr.write('RESOURCE_EXHAUSTED: Individual quota reached. secret_fixture_value');
  process.exit(1);
}
process.stdout.write('AGYHEALTHOK');
`);
    chmodSync(cliPath, 0o700);
    updateSettings(db, {
      default_diary_agent: 'antigravity-cli',
      agents: [{ id: 'antigravity-cli', model: 'Default (CLI config)' }],
    }, runtime());
    const selected = getSettings(db, runtime());
    const settings = updateCanonicalAgentSources(db, 'antigravity-cli', {
      executable: { mode: 'custom', configured_path: cliPath },
      activity_logs: { mode: 'auto', configured_data_roots: [] },
    }, runtime(), selected.revision);
    const before = db.prepare('SELECT * FROM daily_logs').all();
    const gate = new AntigravitySessionGate({ cooldownMs: 3 * 60 * 60_000 });
    const now = new Date('2026-06-30T15:40:00Z');
    const scheduler = new DailySchedulerRuntime(db, runtime, { antigravityGate: gate });
    const result = await scheduler.runNow({ now, force: true });
    expect(result.status).toBe('failed'); expect(result.error_message).toContain('額度');
    expect(db.prepare('SELECT * FROM daily_logs').all()).toEqual(before);
    const row = db.prepare('SELECT status,error,telemetry_json FROM daily_scheduler_runs WHERE date=?').get('2026-06-30') as any;
    expect(row.status).toBe('failed'); expect(row.error).toMatch(/^AI_PROVIDER_UNAVAILABLE:/);
    expect(JSON.parse(row.telemetry_json).actual_agent_ids).toEqual([]);
    expect(result.telemetry.fallback_categories).toContain('quota');
    expect(result.telemetry.fallback_categories).not.toContain('provider_unavailable');
    expect(result.telemetry.provider_failures).toContainEqual({ surface: 'preflight', category: 'quota' });
    expect(JSON.stringify({ result, row })).not.toContain('secret_fixture_value');
    expect(readFileSync(callsFile, 'utf8').trim().split('\n')).toHaveLength(1);

    writeFileSync(modeFile, 'healthy');
    const retry = await gate.ensureHealthy(now.getTime() + 1_000, createAntigravityProbe(settings));
    expect(retry).toMatchObject({ healthy: true, probed: true });
    expect(readFileSync(callsFile, 'utf8').trim().split('\n')).toHaveLength(2);
  });

  it('zero AI success is failed rather than terminal success', async () => {
    const db=setup();const scheduler=new DailySchedulerRuntime(db,runtime,{globalSummaryAgent:null});
    const result=await scheduler.runNow({force:true,now:new Date('2026-06-30T15:40:00Z')});
    expect(result.status).toBe('failed');expect(result.telemetry.daily_highlight.fallback).toBe(1);
    expect(result.telemetry.provider_failures.some((failure) => failure.category === 'provider_unavailable')).toBe(true);
    expect(getSettings(db,runtime()).daily_scheduler.last_status).toBe('failed');
  });

  it('restart and midnight recover original date without touching rolling summaries or confirmed text', async () => {
    const db=setup(); failedRow(db,'2026-06-30','2026-06-30T15:40:00Z');
    db.prepare("UPDATE daily_logs SET global_summary_user='manual highlight',summary_status='confirmed' WHERE date='2026-06-30'").run();
    const summaries=db.prepare('SELECT * FROM project_summaries').all();const diaries=db.prepare('SELECT * FROM project_daily_diaries').all();const cards=db.prepare('SELECT * FROM kanban_cards').all();
    let prompts:string[]=[];
    const scheduler=new DailySchedulerRuntime(db,runtime,{globalSummaryAgent:async prompt=>{prompts.push(prompt);return good();}});
    expect((await scheduler.tick(new Date('2026-06-30T18:39:59Z'))).status).toBe('skipped');
    const result=await scheduler.tick(new Date('2026-06-30T18:40:00Z'));
    expect(result.status).toBe('success');expect(result.date).toBe('2026-06-30');
    expect(prompts).toHaveLength(0);expect(result.daily_highlight_updated).toBe(0);
    expect(db.prepare('SELECT * FROM project_summaries').all()).toEqual(summaries);expect(db.prepare('SELECT * FROM kanban_cards').all()).toEqual(cards);
    expect(db.prepare('SELECT * FROM project_daily_diaries').all()).toEqual(diaries);
    expect((db.prepare("SELECT global_summary_user FROM daily_logs WHERE date='2026-06-30'").get() as any).global_summary_user).toBe('manual highlight');
    expect((await scheduler.tick(new Date('2026-06-30T18:41:00Z'))).status).toBe('skipped');
  });

  it('global backoff blocks other dates, today, and malformed timestamps across instances', async () => {
    const db=setup();failedRow(db,'2026-06-29','2026-06-29T12:00:00Z');failedRow(db,'2026-06-30','2026-06-30T15:39:00Z');
    let calls=0;const scheduler=()=>new DailySchedulerRuntime(db,runtime,{globalSummaryAgent:async()=>{calls++;return good();}});
    expect((await scheduler().tick(new Date('2026-06-30T15:40:00Z'))).status).toBe('skipped');expect(calls).toBe(0);
    failedRow(db,'2026-06-30','bad timestamp');expect((await scheduler().tick(new Date('2026-07-01T12:00:00Z'))).status).toBe('skipped');expect(calls).toBe(0);
  });

  it('complete successes, unrelated failures and expired thirty-day failures never replay', async () => {
    const db=setup();completeHighlightHistory(db,'2026-07-01');failedRow(db,'2026-05-31','2026-05-31T12:00:00Z');failedRow(db,'2026-06-29','2026-06-29T12:00:00Z','unrelated');
    failedRow(db,'2026-06-30','2026-06-30T12:00:00Z');db.prepare("UPDATE daily_scheduler_runs SET status='success' WHERE date='2026-06-30'").run();
    const scheduler=new DailySchedulerRuntime(db,runtime,{globalSummaryAgent:good});
    expect((await scheduler.tick(new Date('2026-07-01T02:00:00Z'))).status).toBe('skipped');
  });

  it('due current date takes priority over backlog', async()=>{
    const db=setup();failedRow(db,'2026-06-29','2026-06-29T12:00:00Z');
    const s=new DailySchedulerRuntime(db,runtime,{globalSummaryAgent:good});
    expect((await s.tick(new Date('2026-06-30T15:40:00Z'))).date).toBe('2026-06-30');
    expect((db.prepare("SELECT status FROM daily_scheduler_runs WHERE date='2026-06-29'").get() as any).status).toBe('failed');
  });

  it('live lease on another date prevents an automatic claim',async()=>{
    const db=setup();failedRow(db,'2026-06-29','2026-06-29T12:00:00Z');
    db.prepare("UPDATE daily_scheduler_runs SET status='running',lease_expires_at='2026-06-30T16:00:00Z' WHERE date='2026-06-29'").run();
    const s=new DailySchedulerRuntime(db,runtime,{globalSummaryAgent:good});
    expect((await s.tick(new Date('2026-06-30T15:40:00Z'))).status).toBe('skipped');
  });
  it('discovery obeys cancellation and never starts generation after lease loss', async () => {
    const controller = new AbortController(); let generations=0; let checks=0;
    const run=createAntigravityPromptRunner({model:'Auto (Gemini)',execFileImpl:async(_f,args,options)=>{
      expect(options.signal).toBe(controller.signal);
      if(args[0]==='models')return {stdout:'gemini-9.9-high\tGemini',stderr:''};
      generations++;return {stdout:'bad',stderr:''};
    }});
    await expect(run('fixture',{signal:controller.signal,assertLease:()=>{if(++checks>=2)throw new Error('lease lost');}})).rejects.toThrow('lease lost');
    expect(generations).toBe(0);controller.abort();
    await expect(run('fixture',{signal:controller.signal})).rejects.toThrow();expect(generations).toBe(0);
  });

  it('seven-day inclusive boundary is eligible, repair goes newest-first and one tick recovers at most one date',async()=>{
    const db=setup();failedRow(db,'2026-06-24','2026-06-24T12:00:00Z');failedRow(db,'2026-06-25','2026-06-25T12:00:00Z');
    db.prepare("DELETE FROM daily_logs WHERE date='2026-06-30'").run();
    const scheduler=new DailySchedulerRuntime(db,runtime,{globalSummaryAgent:good});
    const status=(date:string)=>(db.prepare('SELECT status FROM daily_scheduler_runs WHERE date=?').get(date) as any)?.status;
    const steps:Array<[string,string,string[]]>=[
      ['2026-07-01T02:00:00Z','2026-06-30',['failed','failed']],
      ['2026-07-01T02:01:00Z','2026-06-25',['failed','success']],
      ['2026-07-01T02:02:00Z','2026-06-24',['success','success']],
    ];
    for(const [at,date,after] of steps){
      const result=await scheduler.tick(new Date(at));
      expect(result.status).toBe('success');expect(result.date).toBe(date);
      expect([status('2026-06-24'),status('2026-06-25')]).toEqual(after);
    }
  });

  it('failed backlog retry resets global backoff for another runner and another date',async()=>{
    const db=setup();failedRow(db,'2026-06-29','2026-06-29T12:00:00Z');failedRow(db,'2026-06-30','2026-06-30T12:00:00Z');
    db.prepare("UPDATE daily_logs SET global_summary_user=NULL,summary_status='ai_generated',summary_outcome='deterministic_fallback',fallback_report='fixture failure' WHERE date='2026-06-29'").run();
    db.prepare("DELETE FROM daily_logs WHERE date='2026-06-30'").run();
    const bad=new DailySchedulerRuntime(db,runtime,{globalSummaryAgent:null});
    expect((await bad.tick(new Date('2026-07-01T02:00:00Z'))).status).toBe('failed');
    const next=new DailySchedulerRuntime(db,runtime,{globalSummaryAgent:good});
    expect((await next.tick(new Date('2026-07-01T02:01:00Z'))).status).toBe('skipped');
    expect((db.prepare("SELECT status FROM daily_scheduler_runs WHERE date='2026-06-30'").get() as any).status).toBe('failed');
  });

});
