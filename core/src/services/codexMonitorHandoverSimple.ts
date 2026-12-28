import {randomBytes} from 'node:crypto';
import type {DB} from '../db/index.js';
const KEY='codex_monitor_focused_handover';
type Fence={version:1;token:string;priorEnabled:number;revision:number};
const leaseFields=['active_target_digest','owner_id','lease_token','lease_generation','acquired_at_ms','renewed_at_ms','lease_expires_at_ms'];
export function monitorHandoverInProgress(db:DB):boolean {return Boolean(db.prepare('SELECT 1 FROM schema_meta WHERE key=?').get(KEY));}
export function readMonitorHandoverToken(db:DB):string|null {
 const record=db.prepare('SELECT value FROM schema_meta WHERE key=?').get(KEY) as {value:string}|undefined;
 if(!record)return null;
 try {
  const fence=JSON.parse(record.value) as Fence;
  const row=db.prepare('SELECT * FROM codex_desktop_resume_state WHERE id=1').get() as Record<string,unknown>|undefined;
  if(fence.version!==1||! /^[a-f0-9]{32}$/.test(fence.token)||![0,1].includes(fence.priorEnabled)||!Number.isSafeInteger(fence.revision)||!row||row.enabled!==0||row.revision!==fence.revision||leaseFields.some(key=>row[key]!==null))return null;
  return fence.token;
 } catch {return null;}
}
export function beginMonitorHandover(db:DB,now:number):string {
 if(!Number.isSafeInteger(now)||now<0)throw new Error('monitor_handover_invalid');
 return db.transaction(()=>{
  if(monitorHandoverInProgress(db))throw new Error('monitor_handover_in_progress');
  const row=db.prepare('SELECT * FROM codex_desktop_resume_state WHERE id=1').get() as Record<string,unknown>|undefined;
  if(!row||![0,1].includes(row.enabled as number)||!Number.isSafeInteger(row.revision)||Number(row.revision)>=Number.MAX_SAFE_INTEGER||leaseFields.some(key=>row[key]!==null))throw new Error('monitor_handover_busy');
  const token=randomBytes(16).toString('hex');const fence:Fence={version:1,token,priorEnabled:row.enabled as number,revision:Number(row.revision)+1};
  db.prepare('INSERT INTO schema_meta(key,value) VALUES (?,?)').run(KEY,JSON.stringify(fence));
  db.prepare('UPDATE codex_desktop_resume_state SET enabled=0,revision=?,updated_at_ms=? WHERE id=1').run(fence.revision,now);
  return token;
 }).immediate();
}
/** The caller must independently establish that the replacement worker is ready. */
export function finishMonitorHandover(db:DB,token:string,now:number):void {
 if(!Number.isSafeInteger(now)||now<0)throw new Error('monitor_handover_invalid');
 db.transaction(()=>{
  const record=db.prepare('SELECT value FROM schema_meta WHERE key=?').get(KEY) as {value:string}|undefined;
  let fence:Fence;try{fence=JSON.parse(record?.value??'');}catch{throw new Error('monitor_handover_invalid');}
  if(fence.version!==1||! /^[a-f0-9]{32}$/.test(token)||token!==fence.token||![0,1].includes(fence.priorEnabled)||!Number.isSafeInteger(fence.revision))throw new Error('monitor_handover_invalid');
  const result=db.prepare(`UPDATE codex_desktop_resume_state SET enabled=?,revision=revision+1,updated_at_ms=? WHERE id=1 AND enabled=0 AND revision=? AND active_target_digest IS NULL AND owner_id IS NULL AND lease_token IS NULL AND lease_generation IS NULL AND acquired_at_ms IS NULL AND renewed_at_ms IS NULL AND lease_expires_at_ms IS NULL`).run(fence.priorEnabled,now,fence.revision);
  if(result.changes!==1)throw new Error('monitor_handover_changed');
  if(db.prepare('DELETE FROM schema_meta WHERE key=? AND value=?').run(KEY,record!.value).changes!==1)throw new Error('monitor_handover_changed');
 }).immediate();
}
