import {describe,it,expect,vi,afterEach} from 'vitest';
import {createHash} from 'node:crypto';
import {mkdtempSync,mkdirSync,readFileSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';import {join} from 'node:path';
import {openDb} from '../src/db/index.js';
import {beginMonitorHandover} from '../src/services/codexMonitorHandoverSimple.js';
const fake=vi.hoisted(()=>({loaded:false,other:false,bootstrapFail:false,calls:[] as Array<[string,string[]]>}));
vi.mock('node:child_process',async(importOriginal)=>({...(await importOriginal<typeof import('node:child_process')>()),spawnSync:(program:string,args:string[])=>{
 fake.calls.push([program,args]);
 if(program==='/bin/ps')return {status:0,stdout:args.includes('-p')?`${process.getuid!()} 123 /node src/backgroundRunner.ts run\n`:'',stderr:''};
 if(program!=='/bin/launchctl')throw new Error('unexpected command');
 if(args[0]==='print-disabled')return {status:0,stdout:'"com.ysjblog.devdiary.background" => enabled',stderr:''};
 if(args[0]==='list')return {status:0,stdout:fake.other?'1 0 com.example.devdiary.background\n':'PID Status Label\n',stderr:''};
 if(args[0]==='print')return fake.loaded?{status:0,stdout:`path = ${process.env.FOCUSED_TEST_SOURCE}\npid = 123\n`,stderr:''}:{status:1,stdout:'',stderr:'Could not find service'};
 if(args[0]==='bootstrap'){if(fake.bootstrapFail)return {status:1,stdout:'',stderr:'synthetic failure'};fake.loaded=true;return {status:0,stdout:'',stderr:''};}
 throw new Error('unexpected launchctl action');
}}));
import {main,workerHealthy} from '../src/monitorWatchdog.js';
const tempDirs:string[]=[];const argv=process.argv;
afterEach(()=>{process.argv=argv;vi.unstubAllEnvs();fake.loaded=false;fake.other=false;fake.bootstrapFail=false;fake.calls=[];vi.restoreAllMocks();for(const dir of tempDirs.splice(0))rmSync(dir,{recursive:true,force:true});});
function setup(){
 const dir=mkdtempSync(join(tmpdir(),'devdiary-watchdog-integration-'));tempDirs.push(dir);
 const app=join(dir,'Library/Application Support/DevDiary');mkdirSync(app,{recursive:true});
 const dbPath=join(app,'DevDiary.sqlite');const db=openDb(dbPath);db.close();
 const source=join(dir,'managed.plist'),registration=join(dir,'registration.plist');writeFileSync(source,'synthetic managed plist');symlinkSync(source,registration);
 const expected=createHash('sha256').update('synthetic managed plist').digest('hex');
 vi.stubEnv('HOME',dir);vi.stubEnv('DEVDIARY_DB',dbPath);vi.stubEnv('FOCUSED_TEST_SOURCE',source);
 process.argv=['node','monitorWatchdog.ts',source,registration,expected,String(process.getuid!())];
 return {app,registration};
}
describe('watchdog isolated integration',()=>{
 it('reserves before bootstrapping only the intended service and reports recovering',async()=>{
  const {app,registration}=setup();await main();
  const status=JSON.parse(readFileSync(join(app,'codex-monitor-watchdog.json'),'utf8'));
  const attempts=JSON.parse(readFileSync(join(app,'codex-monitor-retry.json'),'utf8'));
  expect(status.status).toBe('recovering');expect(attempts.attempts).toHaveLength(1);
  const boot=fake.calls.filter(([,args])=>args[0]==='bootstrap');expect(boot).toHaveLength(1);expect(boot[0]![1][2]).toBe(registration);
  expect(fake.calls.some(([,args])=>['bootout','kickstart'].includes(args[0]!))).toBe(false);
 });
 it('shows pending handover and allows safe restart only when the service is absent',async()=>{
  const {app}=setup();const db=openDb(join(app,'DevDiary.sqlite'));beginMonitorHandover(db,Date.now());db.close();
  fake.loaded=true;await main();
  expect(JSON.parse(readFileSync(join(app,'codex-monitor-watchdog.json'),'utf8'))).toMatchObject({status:'attention',reason:'handover_in_progress'});
  expect(fake.calls.some(([,args])=>args[0]==='bootstrap')).toBe(false);
  fake.loaded=false;fake.calls=[];await main();
  expect(JSON.parse(readFileSync(join(app,'codex-monitor-watchdog.json'),'utf8'))).toMatchObject({status:'recovering'});
  expect(fake.calls.filter(([,args])=>args[0]==='bootstrap')).toHaveLength(1);
 });
 it('keeps recovery exhausted after three failures even when time passes',async()=>{
  const {app}=setup();fake.bootstrapFail=true;let now=1_000_000;vi.spyOn(Date,'now').mockImplementation(()=>now);
  await main();now+=1000;await main();now+=1000;await main();now+=700_000;await main();
  expect(fake.calls.filter(([,args])=>args[0]==='bootstrap')).toHaveLength(3);
  expect(JSON.parse(readFileSync(join(app,'codex-monitor-watchdog.json'),'utf8'))).toMatchObject({status:'attention',reason:'recovery_exhausted'});
 });
 it('reports attention when a healthy managed worker coexists with another service',async()=>{
  const {app}=setup();fake.loaded=true;fake.other=true;const dbPath=join(app,'DevDiary.sqlite');
  const fakeStart=`${process.getuid!()} 123 /node src/backgroundRunner.ts run`;
  writeFileSync(join(app,'codex-resume-heartbeat.json'),JSON.stringify({version:2,pid:process.pid,at:Date.now(),db:createHash('sha256').update(dbPath).digest('hex'),start:createHash('sha256').update(fakeStart).digest('hex')}));
  expect(workerHealthy(app,dbPath,'pid = 123',process.getuid!())).toBe(true);
  await main();expect(JSON.parse(readFileSync(join(app,'codex-monitor-watchdog.json'),'utf8'))).toMatchObject({status:'attention',reason:'other_service_unconfirmed'});
  expect(fake.calls.some(([,args])=>args[0]==='bootstrap')).toBe(false);
 });
 it('does not bootstrap when another background service is loaded',async()=>{
  const {app}=setup();fake.other=true;await main();
  expect(JSON.parse(readFileSync(join(app,'codex-monitor-watchdog.json'),'utf8'))).toMatchObject({status:'attention',reason:'other_service_unconfirmed'});
  expect(fake.calls.some(([,args])=>args[0]==='bootstrap')).toBe(false);
 });
});
