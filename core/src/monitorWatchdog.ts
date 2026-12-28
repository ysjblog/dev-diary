import {spawnSync} from 'node:child_process';
import {createHash,randomBytes} from 'node:crypto';
import {existsSync,lstatSync,readFileSync,readlinkSync,renameSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import Database from 'better-sqlite3';
import {defaultAppDataDir,resolveRuntimeConfig} from './runtimeConfig.js';
import {readResumeHeartbeat} from './services/codexResumeHeartbeat.js';
import {decideMonitorRecovery,runMonitorRecovery} from './services/codexMonitorRecoveryPolicy.js';

const LABEL='com.ysjblog.devdiary.background';
const digest=(s:string)=>createHash('sha256').update(s).digest('hex');
type CommandResult={ok:boolean;out:string;err:string};
function command(program:string,args:string[]):CommandResult {
 const r=spawnSync(program,args,{encoding:'utf8',timeout:3000,maxBuffer:1_048_576,env:{PATH:'/usr/bin:/bin:/usr/sbin:/sbin',LC_ALL:'C'}});
 return {ok:r.status===0,out:r.stdout??'',err:r.stderr??''};
}
function serviceState(domain:string,label:string):{state:'loaded'|'absent'|'unknown';output:string} {
 const r=command('/bin/launchctl',['print',`${domain}/${label}`]);
 if(r.ok)return {state:'loaded',output:r.out};
 if(/could not find service|service not found|no such process/i.test(r.err+'\n'+r.out))return {state:'absent',output:''};
 return {state:'unknown',output:''};
}
function registrationValid(registration:string,source:string,expected:string):boolean {
 try {
  const link=lstatSync(registration);if(!link.isSymbolicLink())return false;
  const dest=readlinkSync(registration);if(resolve(join(registration,'..'),dest)!==source)return false;
  const metadata=lstatSync(source);if(!metadata.isFile()||metadata.isSymbolicLink()||metadata.size>65536)return false;
  return digest(readFileSync(source,'utf8'))===expected;
 }catch{return false;}
}
export function sourceMatches(output:string,source:string):boolean {
 const matches=[...output.matchAll(/^\s*path = (.+)$/gm)];return matches.length===1 && matches[0]![1]===source;
}
export function workerProcessMatches(output:string,uid:number,servicePid:string):boolean {
 const match=/^\s*(\d+)\s+(\d+)\s+(.+)\s*$/.exec(output);
 return !!match && Number(match[1])===uid && match[2]===servicePid && /(?:^|\s)src\/backgroundRunner\.ts(?:\s|$)/.test(match[3]!);
}
export function watchdogHeartbeatRecent(at:number|null,now:number):boolean {
 return at!==null&&Number.isSafeInteger(at)&&at<=now&&now-at<=75_000;
}
export function workerHealthy(appDir:string,dbPath:string,output:string,uid:number):boolean {
 const servicePid=/^\s*pid = ([0-9]+)\s*$/m.exec(output)?.[1];const now=Date.now();if(!servicePid||!watchdogHeartbeatRecent(readResumeHeartbeat(appDir,now,undefined,dbPath),now))return false;
 try {
  const heartbeat=JSON.parse(readFileSync(join(appDir,'codex-resume-heartbeat.json'),'utf8'));
  if(!Number.isSafeInteger(heartbeat.pid)||heartbeat.pid<=0)return false;
  const p=command('/bin/ps',['-ww','-p',String(heartbeat.pid),'-o','uid=','-o','ppid=','-o','args=']);
  return p.ok && workerProcessMatches(p.out,uid,servicePid);
 }catch{return false;}
}
export function staleLockCanBeRecovered(appDir:string,processState:(pid:number)=>'alive'|'absent'|'unknown'=(pid)=>{
 try {process.kill(pid,0);return 'alive';}catch(error){return (error as NodeJS.ErrnoException).code==='ESRCH'?'absent':'unknown';}
}):boolean {
 try {
  const lock=join(appDir,'background-runner.lock');
  let metadata;try {metadata=lstatSync(lock);}catch(error){return (error as NodeJS.ErrnoException).code==='ENOENT';}
  if(!metadata.isDirectory()||metadata.isSymbolicLink())return false;
  const path=join(lock,'pid'),file=lstatSync(path);if(!file.isFile()||file.isSymbolicLink()||file.size>32)return false;
  const raw=readFileSync(path,'utf8').trim();if(!/^[1-9][0-9]*$/.test(raw))return false;
  const pid=Number(raw);return Number.isSafeInteger(pid)&&processState(pid)==='absent';
 }catch{return false;}
}
function noBackgroundWorker(uid:number,appDir:string):boolean {
 try {
  if(!staleLockCanBeRecovered(appDir))return false;
  const p=command('/bin/ps',['-axww','-o','uid=','-o','args=']);if(!p.ok)return false;
  return !p.out.split('\n').some(line=>{const m=/^\s*(\d+)\s+(.+)$/.exec(line);return !!m&&Number(m[1])===uid&&/(?:^|\s)src\/backgroundRunner\.ts(?:\s|$)/.test(m[2]!);});
 }catch{return false;}
}
export function otherBackgroundLabels(output:string,current:string):string[] {
 return output.split('\n').map(line=>line.trim().split(/\s+/).at(-1)??'').filter(label=>label!==current&&label.endsWith('.devdiary.background'));
}
function noOtherBackgroundJobs():boolean {
 const result=command('/bin/launchctl',['list']);return result.ok&&otherBackgroundLabels(result.out,LABEL).length===0;
}
function dispatchIdle(dbPath:string):boolean {
 let db:Database.Database|undefined;
 try {
  db=new Database(dbPath,{readonly:true,fileMustExist:true});
  const s=db.prepare('SELECT active_target_digest,owner_id,lease_token,lease_generation,acquired_at_ms,renewed_at_ms,lease_expires_at_ms FROM codex_desktop_resume_state WHERE id=1').get() as Record<string,unknown>|undefined;
  const q=db.prepare('SELECT COUNT(*) AS n FROM codex_desktop_resume_targets WHERE lock_quarantine_required<>0').get() as {n:number};
  return !!s&&Object.values(s).every(value=>value===null)&&q.n===0;
 }catch{return false;}finally{db?.close();}
}
function handoverPending(dbPath:string):boolean {
 let db:Database.Database|undefined;
 try {db=new Database(dbPath,{readonly:true,fileMustExist:true});return Boolean(db.prepare("SELECT 1 FROM schema_meta WHERE key='codex_monitor_focused_handover'").get());}
 catch{return true;}finally{db?.close();}
}
function writeAtomic(path:string,value:unknown):void {
 const temp=`${path}.${randomBytes(8).toString('hex')}.tmp`;writeFileSync(temp,JSON.stringify(value),{flag:'wx',mode:0o600});renameSync(temp,path);
}
type RetryState={attempts:number[];exhausted:boolean};
export function parseRetryState(value:unknown,now:number):RetryState|null {
 if(!value||typeof value!=='object')return null;
 const v=value as {version?:unknown;attempts?:unknown;exhausted?:unknown};
 if(v.version!==1||typeof v.exhausted!=='boolean'||!Array.isArray(v.attempts)||v.attempts.length>3||v.attempts.some((at:unknown)=>!Number.isSafeInteger(at)||Number(at)<0||Number(at)>now))return null;
 return {attempts:v.attempts.filter((at:number)=>now-at<=600_000),exhausted:v.exhausted};
}
function attemptsAt(path:string,now:number):RetryState|null {
 try {
  if(!existsSync(path))return {attempts:[],exhausted:false};
  const meta=lstatSync(path);if(!meta.isFile()||meta.isSymbolicLink()||meta.size>4096)return null;
  return parseRetryState(JSON.parse(readFileSync(path,'utf8')),now);
 }catch{return null;}
}

export async function main():Promise<void> {
 if(process.argv.length!==6)throw new Error('invalid arguments');
 const [, ,source,registration,expected,uidText]=process.argv;
 const uid=Number(uidText);if(!source||!registration||!expected||!/^[a-f0-9]{64}$/.test(expected)||!Number.isSafeInteger(uid)||uid!==process.getuid?.())throw new Error('invalid identity');
 const appDir=defaultAppDataDir(),dbPath=resolveRuntimeConfig().dbPath,domain=`gui/${uid}`,now=Date.now();
 let state:'checking'|'ready'|'recovering'|'attention'='checking';let reason:string|undefined;
 try {
  if(!registrationValid(registration,source,expected))throw new Error('service_identity_unknown');
  const disabled=command('/bin/launchctl',['print-disabled',domain]);
  if(!disabled.ok)throw new Error('service_identity_unknown');
  const disabledMatch=new RegExp(`"${LABEL.replaceAll('.','\\.')}"\\s*=>\\s*(enabled|disabled)`).exec(disabled.out);
  if(!disabledMatch)throw new Error('service_identity_unknown');
  const main=serviceState(domain,LABEL);
  const attemptsPath=join(appDir,'codex-monitor-retry.json');const retry=attemptsAt(attemptsPath,now);
  if(!retry)throw new Error('recovery_state_unknown');
  const service=disabledMatch[1]==='disabled'?'disabled':main.state==='loaded'&&!sourceMatches(main.output,source)?'unknown':main.state;
  const otherServicesClear=noOtherBackgroundJobs();
  const oldWorker=otherServicesClear&&noBackgroundWorker(uid,appDir)?'absent':'unknown';
  const dispatch=dispatchIdle(dbPath)?'idle':'unknown';
  const workerOk=main.state==='loaded'&&workerHealthy(appDir,dbPath,main.output,uid);
  const result=await runMonitorRecovery({service,oldWorker,dispatch,workerHealthy:workerOk,handoverPending:handoverPending(dbPath),otherServicesClear,exhausted:retry.exhausted,attempts:retry.attempts,now,
   reserve:async()=>{const attempts=[...retry.attempts,now];writeAtomic(attemptsPath,{version:1,attempts,exhausted:attempts.length>=3});return true;},
   recheck:async()=>registrationValid(registration,source,expected)&&serviceState(domain,LABEL).state==='absent'&&noOtherBackgroundJobs()&&noBackgroundWorker(uid,appDir)&&dispatchIdle(dbPath),
   bootstrap:async()=>command('/bin/launchctl',['bootstrap',domain,registration]).ok,
   readback:async()=>{const result=serviceState(domain,LABEL);return result.state==='loaded'&&sourceMatches(result.output,source);},
  });
  if(result.action==='observe'){state='ready';if(workerOk && (retry.exhausted || retry.attempts.length))writeAtomic(attemptsPath,{version:1,attempts:[],exhausted:false});}else if(result.action==='recovering')state='recovering';else {state='attention';reason=result.reason;}
 } catch(error) {state='attention';reason=error instanceof Error?error.message:'recovery_failed';}
 const allow=new Set(['service_missing','service_disabled','service_identity_unknown','worker_unconfirmed','old_worker_unconfirmed','dispatch_in_progress','recovery_exhausted','recovery_failed','recovery_state_unknown','handover_in_progress','other_service_unconfirmed']);
 writeAtomic(join(appDir,'codex-monitor-watchdog.json'),{version:1,checked_at_ms:Date.now(),status:state,...(reason&&allow.has(reason)?{reason}:{} )});
}
if(import.meta.url===(process.argv[1]?pathToFileURL(process.argv[1]).href:''))main().catch(()=>{process.stderr.write('monitor_watchdog_failed\n');process.exitCode=1;});
