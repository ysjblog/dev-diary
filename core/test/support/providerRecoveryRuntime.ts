/** Isolated acceptance runtime. Never opens the user's DB or a real provider. */
import { mkdtempSync, writeFileSync, readFileSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../../src/db/index.js';
import { seedDatabase } from '../../src/db/seed.js';
import { createServer } from '../../src/server.js';
import { getSettings, updateSettings } from '../../src/services/settings.js';
import { DailySchedulerRuntime } from '../../src/services/dailyScheduler.js';
import { AntigravitySessionGate } from '../../src/services/antigravitySession.js';
import { writeRuntimeManifest } from '../../src/services/runtimeManifest.js';

const root = mkdtempSync(join(tmpdir(), 'devdiary-recovery-runtime-'));
const dbPath = join(root, 'fixture.sqlite');
const modeFile = join(root, 'mode');
const callsFile = join(root, 'calls');
const cli = join(root, 'agy');
process.env.DEVDIARY_ANTIGRAVITY_EXEC_TIMEOUT_MS = '5000';
writeFileSync(modeFile, 'success'); writeFileSync(callsFile, '');
writeFileSync(cli, `#!/usr/bin/env node
const fs = require('fs');
const args = process.argv.slice(2);
const mode = fs.readFileSync(${JSON.stringify(modeFile)}, 'utf8');
const prompt = args[args.indexOf('--print') + 1] || '';
const kind = args[0] === 'models' ? 'models' : prompt.includes('AGYHEALTHOK') ? 'health' : 'generation';
fs.appendFileSync(${JSON.stringify(callsFile)}, JSON.stringify({
  kind,
  model: args.includes('--model') ? args[args.indexOf('--model') + 1] : null,
}) + '\\n');
if (args[0] === 'models') {
  process.stdout.write('claude-fixture\\tOther\\ngemini-9.9-fixture\\tGemini\\n');
  process.exit(0);
}
if (mode === 'quota') {
  process.stderr.write('You are not logged into Antigravity. RESOURCE_EXHAUSTED: Individual quota reached. secret_fixture_value');
  process.exit(1);
}
if (mode === 'timeout-auth-after-health' && kind === 'generation') {
  process.stderr.write('Please sign in to continue fixture_secret_value', () => setTimeout(() => {}, 10_000));
}
if (kind === 'health') {
  process.stdout.write('AGYHEALTHOK');
  process.exit(0);
}
if (mode === 'auth-after-health') {
  process.stderr.write('not logged in fixture_secret_value');
  process.exit(1);
}
process.stdout.write('## 隔離測試日誌\\n- 達成：完成測試\\n- 阻礙：無\\n- 下一步：驗證');
`); chmodSync(cli, 0o700);
process.env.DEVDIARY_ANTIGRAVITY_BIN = cli;
let now = new Date('2026-06-30T15:40:00Z');
const db = openDb(dbPath);seedDatabase(db,{today:'2026-06-30',days:3,seed:1337});
const runtime = () => ({activeDbPath:dbPath,projectRoots:[]});
function configure() {
  const settings=getSettings(db,runtime());
  updateSettings(db,{default_diary_agent:'antigravity-cli',agents:settings.agents.map(a=>({id:a.id,enabled:a.enabled,reasoning:a.reasoning,model:a.id==='antigravity-cli'?'Auto (Gemini)':a.model})),daily_scheduler:{enabled:true,run_time_local:'23:40'}},runtime());
}
configure();
let scheduler = new DailySchedulerRuntime(db,runtime,{now:()=>now,antigravityGate:new AntigravitySessionGate()});
const bridge = {getStatus:()=>scheduler.getStatus(),runNow:(input:any)=>scheduler.runNow(input)} as DailySchedulerRuntime;
const identity={port:0,pid:process.pid,startedAt:new Date().toISOString()};
const manifest=join(root,'runtime.json');
const app=createServer(db,{dbPath,projectRoots:[],additionalBrowserOrigins:['http://127.0.0.1:5176'],dailyScheduler:bridge,runtime:identity,runtimeManifestPath:manifest,agentDetector:async()=>({checked_at:new Date().toISOString(),agents:[]}) as any});
app.post('/fixture/setup',(req,res)=>{
  const mode=['quota','auth-after-health','timeout-auth-after-health'].includes(req.body.mode)?req.body.mode:'success';writeFileSync(modeFile,mode);writeFileSync(callsFile,'');
  db.prepare('DELETE FROM daily_scheduler_runs').run();configure();
  if(req.body.backlog){
    db.prepare("INSERT INTO daily_scheduler_runs(date,owner_instance_id,lease_expires_at,status,started_at,completed_at,error) VALUES ('2026-06-30','fixture','2026-06-30T15:40:00Z','failed','2026-06-30T15:40:00Z','2026-06-30T15:40:00Z','AI_PROVIDER_UNAVAILABLE: fixture')").run();
  }
  now=new Date(req.body.now||'2026-06-30T15:40:00Z');
  scheduler=new DailySchedulerRuntime(db,runtime,{now:()=>now,antigravityGate:new AntigravitySessionGate()});res.json({ok:true});
});
app.post('/fixture/tick',async(req,res)=>{
  if(req.body.now)now=new Date(req.body.now);
  if(req.body.restart)scheduler=new DailySchedulerRuntime(db,runtime,{now:()=>now,antigravityGate:new AntigravitySessionGate()});
  res.json(await scheduler.tick(now));
});
app.post('/fixture/retry',async(req,res)=>{
  if(req.body.mode!=='success')return res.status(400).json({error:'fixture retry only accepts success mode'});
  writeFileSync(modeFile,'success');
  now=new Date(req.body.now||'2026-06-30T18:40:00Z');
  res.json(await scheduler.runNow({now,force:true}));
});
app.get('/fixture/state',(_req,res)=>res.json({runs:db.prepare('SELECT date,status,error,telemetry_json FROM daily_scheduler_runs ORDER BY date').all(),highlights:db.prepare('SELECT date,summary_status,summary_outcome FROM daily_logs ORDER BY date').all(),calls:readFileSync(callsFile,'utf8').trim().split('\n').filter(Boolean).map(x=>JSON.parse(x)),settings:getSettings(db,runtime()).agents.map(a=>({id:a.id,model:a.model}))}));
const server=app.listen(Number(process.env.DEVDIARY_FIXTURE_PORT || 0),'127.0.0.1',()=>{const a=server.address();if(!a||typeof a==='string')throw new Error('listen');identity.port=a.port;writeRuntimeManifest({path:manifest,host:'127.0.0.1',port:a.port,pid:process.pid,startedAt:identity.startedAt});process.stdout.write(JSON.stringify({url:`http://127.0.0.1:${a.port}`,root,manifest})+'\n');});
