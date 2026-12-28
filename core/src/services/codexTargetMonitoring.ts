import { createHash, randomBytes } from 'node:crypto';
import { closeSync, constants, fstatSync, openSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import type { DB } from '../db/index.js';

const FILENAME = 'codex-target-monitoring.json';
const MAX_AGE_MS = 180_000;
const MAX_BYTES = 1_048_576;
const digest = (value:string) => createHash('sha256').update(value).digest('hex');
type Capture = { digest:string; fingerprint:string };
type Observation = Capture & {status:'success'|'failed';checked_at_ms:number};
type Worker = {pid:number;start:string};

export function processStart(pid:number):string|null {
  if (!Number.isSafeInteger(pid) || pid <= 0) return null;
  const result=spawnSync('/bin/ps',['-p',String(pid),'-o','lstart='],{encoding:'utf8',timeout:2000,maxBuffer:1024,env:{PATH:'/usr/bin:/bin',LC_ALL:'C'}});
  const value=result.status===0 ? result.stdout.trim() : '';
  return value && value.length<=100 && !value.includes('\n') ? value : null;
}

export function captureTargetMonitoring(db:DB, targetDigest:string):Capture|null {
  const row=db.prepare(`SELECT t.thread_id,t.enabled,t.session_locator,t.timezone_id,t.timezone_authority,
    t.registration_file_dev,t.registration_file_ino,t.registration_end_offset,t.registration_prefix_digest,
    t.registered_at_ms,s.revision,s.enabled AS global_enabled
    FROM codex_desktop_resume_targets t CROSS JOIN codex_desktop_resume_state s
    WHERE t.target_key_digest=? AND s.id=1`).get(targetDigest) as Record<string,unknown>|undefined;
  if (!row || row.enabled!==1 || row.global_enabled!==1 || !Number.isSafeInteger(row.revision)) return null;
  return {digest:targetDigest,fingerprint:digest(JSON.stringify(row))};
}

export function writeTargetMonitoring(dir:string,dbPath:string,worker:Worker,observations:Observation[],at:number):void {
  if (!Number.isSafeInteger(worker.pid)||worker.pid<=0||!worker.start||!Number.isSafeInteger(at)||at<0||observations.length>4096) throw new Error('target_monitoring_invalid');
  const body=JSON.stringify({version:1,db:digest(dbPath),pid:worker.pid,start:digest(worker.start),at,observations});
  if (Buffer.byteLength(body)>MAX_BYTES) throw new Error('target_monitoring_too_large');
  const temp=join(dir,`.codex-target-monitoring.${randomBytes(16).toString('hex')}.tmp`);
  writeFileSync(temp,body,{mode:0o600,flag:'wx'});
  renameSync(temp,join(dir,FILENAME));
}

export function readTargetMonitoring(dir:string,db:DB,dbPath:string,now=Date.now(),identify:(pid:number)=>string|null=processStart):Record<string,{status:'success'|'failed';checked_at_ms:number}> {
  try {
    const fd=openSync(join(dir,FILENAME),constants.O_RDONLY|constants.O_NOFOLLOW);
    let raw:string;
    try {const stat=fstatSync(fd);if(!stat.isFile()||stat.size>MAX_BYTES)return {};raw=readFileSync(fd,'utf8');} finally {closeSync(fd);}
    const body=JSON.parse(raw);
    if(body?.version!==1||body.db!==digest(dbPath)||!Number.isSafeInteger(body.pid)||body.pid<=0||!Number.isSafeInteger(body.at)||body.at>now||now-body.at>MAX_AGE_MS||!Array.isArray(body.observations)||body.observations.length>4096)return {};
    const start=identify(body.pid);if(!start||body.start!==digest(start))return {};
    const result:Record<string,{status:'success'|'failed';checked_at_ms:number}>={};
    for(const item of body.observations) {
      if(!item||typeof item.digest!=='string'||!/^[a-f0-9]{64}$/.test(item.digest)||typeof item.fingerprint!=='string'||!['success','failed'].includes(item.status)||!Number.isSafeInteger(item.checked_at_ms)||item.checked_at_ms>body.at||item.checked_at_ms>now||now-item.checked_at_ms>MAX_AGE_MS)continue;
      const current=captureTargetMonitoring(db,item.digest);
      if(current?.fingerprint===item.fingerprint)result[item.digest]={status:item.status,checked_at_ms:item.checked_at_ms};
    }
    return result;
  } catch {return {};}
}

export function createTargetMonitoringObserver(db:DB,dir:string,dbPath:string,worker:Worker,now:()=>number=Date.now) {
  const pending=new Map<string,Capture>();
  const completed=new Map<string,Observation>();
  const publish=()=> {
    const at=now();
    for(const [key,value] of completed) if(value.checked_at_ms>at || at-value.checked_at_ms>MAX_AGE_MS || captureTargetMonitoring(db,key)?.fingerprint!==value.fingerprint)completed.delete(key);
    writeTargetMonitoring(dir,dbPath,worker,[...completed.values()],at);
  };
  return {
    begin(targetDigest:string):string|null {
      const captured=captureTargetMonitoring(db,targetDigest);
      completed.delete(targetDigest);
      try {publish();} catch { /* Observations never authorize dispatch. */ }
      if(!captured || pending.size>=4096)return null;
      const token=randomBytes(16).toString('hex');pending.set(token,captured);return token;
    },
    finish(token:string,status:'success'|'failed'):void {
      const captured=pending.get(token);pending.delete(token);if(!captured)return;
      if(captureTargetMonitoring(db,captured.digest)?.fingerprint===captured.fingerprint)completed.set(captured.digest,{...captured,status,checked_at_ms:now()});
      try {publish();} catch { /* A failed status write never authorizes dispatch. */ }
    },
    clear():void {completed.clear();pending.clear();try {publish();}catch { /* readers treat stale data as unknown */ }},
  };
}
