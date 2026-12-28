import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import type { DB } from '../db/index.js';
import type { VerifiedTargetRegistration } from './codexDesktopResumeRepository.js';
import { codexTargetKeyDigest } from './codexDesktopResumeContracts.js';
import { findUnresolvedPreRegistrationQuota } from './codexPreRegistrationEvidence.js';
import { isResumeInventoryReady, verifyResumeInventoryPrefix } from './codexResumeInventory.js';

export type PreRegistrationPlan = {kind:'none'|'unknown'} | {kind:'candidate';registration:VerifiedTargetRegistration;evidenceId:string};
const digest=(input:Buffer|string)=>createHash('sha256').update(input).digest('hex');
export function verifyPreRegistrationPredecessors(db:DB,threadId:string,locator:string,roots:string[]):boolean {
 try {
  if(!isResumeInventoryReady(db,roots))return false;
  if(db.prepare('SELECT 1 FROM codex_resume_inventory WHERE locator=?').get(locator))return true;
  const previous=db.prepare('SELECT * FROM codex_resume_inventory WHERE session_digest=?').all(codexTargetKeyDigest(threadId)) as Array<{locator:string;session_started_at_ms:number|null;file_dev:string;file_ino:string;end_offset:number;prefix_digest:string;session_digest:string}>;
  const store=locator.split('/').slice(0,2).join('/'),deadline=Date.now()+5_000;
  for(const entry of previous){
   if(entry.locator.split('/').slice(0,2).join('/')!==store||!Number.isSafeInteger(entry.session_started_at_ms))return false;
   const match=/^r([0-9]+)\/(.+)$/.exec(entry.locator),root=match?roots[Number(match[1])]:undefined;if(!match||!root)return false;
   const base=resolve(root),path=resolve(base,match[2]!);if(!path.startsWith(base+sep))return false;
   if(!verifyResumeInventoryPrefix(path,{locator:entry.locator,dev:entry.file_dev,ino:entry.file_ino,offset:entry.end_offset,prefixDigest:entry.prefix_digest,sessionDigest:entry.session_digest,sessionStartedAt:entry.session_started_at_ms},()=>Date.now()<=deadline))return false;
  }
  return Date.now()<=deadline;
 } catch{return false;}
}
export function preparePreRegistrationEvidence(db:DB,proof:VerifiedTargetRegistration,roots:string[],now=Date.now()):PreRegistrationPlan {
 try {
  const deadline=Date.now()+5_000;
  const record=db.prepare("SELECT value FROM schema_meta WHERE key='codex_resume_inventory_v1'").get() as {value:string}|undefined;
  if(!record)return {kind:'unknown'};
  const marker=JSON.parse(record.value) as {rootsDigest?:string;activatedAt?:number};
  if(marker.rootsDigest!==digest(JSON.stringify(roots.map(root=>resolve(root))))||!Number.isSafeInteger(marker.activatedAt)||!Number.isSafeInteger(now)||now<marker.activatedAt!)return {kind:'unknown'};
  const item=db.prepare('SELECT * FROM codex_resume_inventory WHERE locator=?').get(proof.session_locator) as {file_dev:string;file_ino:string;end_offset:number;prefix_digest:string}|undefined;
  if(item && (item.file_dev!==proof.registration_file_dev||item.file_ino!==proof.registration_file_ino))return {kind:'unknown'};
  const previous=!item ? db.prepare('SELECT * FROM codex_resume_inventory WHERE session_digest=?').all(codexTargetKeyDigest(proof.thread_id)) as Array<{locator:string;session_started_at_ms:number|null;file_dev:string;file_ino:string;end_offset:number;prefix_digest:string;session_digest:string}> : [];
  const store=proof.session_locator.split('/').slice(0,2).join('/');
  if(previous.some(entry=>entry.locator.split('/').slice(0,2).join('/')!==store||!Number.isSafeInteger(entry.session_started_at_ms)))return {kind:'unknown'};
  const m=/^r([0-9]+)\/(.+)$/.exec(proof.session_locator),root=m?roots[Number(m[1])]:undefined;if(!m||!root)return {kind:'unknown'};
  const base=resolve(root),path=resolve(base,m[2]!);if(!path.startsWith(base+sep))return {kind:'unknown'};
  for(const entry of previous){
   const match=/^r([0-9]+)\/(.+)$/.exec(entry.locator),oldRoot=match?roots[Number(match[1])]:undefined;if(!match||!oldRoot)return {kind:'unknown'};
   const oldBase=resolve(oldRoot),oldPath=resolve(oldBase,match[2]!);if(!oldPath.startsWith(oldBase+sep))return {kind:'unknown'};
   if(!verifyResumeInventoryPrefix(oldPath,{locator:entry.locator,dev:entry.file_dev,ino:entry.file_ino,offset:entry.end_offset,prefixDigest:entry.prefix_digest,sessionDigest:entry.session_digest,sessionStartedAt:entry.session_started_at_ms},()=>Date.now()<=deadline))return {kind:'unknown'};
  }
  const length=Number(proof.registration_end_offset);if(!Number.isSafeInteger(length)||length<(item?.end_offset??0)||length>1024*1024*1024)return {kind:'unknown'};
  const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW);let raw:Buffer;
  try {
   const before=fstatSync(fd,{bigint:true});if(!before.isFile()||before.dev.toString()!==proof.registration_file_dev||before.ino.toString()!==proof.registration_file_ino||before.size!==BigInt(length))return {kind:'unknown'};
   raw=Buffer.alloc(length);let read=0;while(read<length){if(Date.now()>deadline)return {kind:'unknown'};const n=readSync(fd,raw,read,Math.min(64*1024,length-read),read);if(n<=0)return {kind:'unknown'};read+=n;}
   const after=fstatSync(fd,{bigint:true});if(before.dev!==after.dev||before.ino!==after.ino||before.size!==after.size||before.mtimeNs!==after.mtimeNs)return {kind:'unknown'};
  } finally {closeSync(fd);}
  if(digest(raw)!==proof.registration_prefix_digest||Date.now()>deadline)return {kind:'unknown'};
  let boundary:number;let newStarted:number|null=null;
  if(item){boundary=item.end_offset;if(digest(raw.subarray(0,boundary))!==item.prefix_digest)return {kind:'unknown'};}
  else {
   const newline=raw.indexOf(10);if(newline<0)return {kind:'unknown'};
   const meta=JSON.parse(raw.subarray(0,newline).toString('utf8')) as {type?:string;timestamp?:string;payload?:{id?:string}};
   const started=typeof meta.timestamp==='string'?Date.parse(meta.timestamp):NaN;
   if(meta.type!=='session_meta'||meta.payload?.id!==proof.thread_id||!Number.isSafeInteger(started)||new Date(started).toISOString()!==meta.timestamp||started<=marker.activatedAt!||started>now)return {kind:'unknown'};
   if(previous.some(entry=>started<=entry.session_started_at_ms!))return {kind:'unknown'};
   newStarted=started;
   boundary=newline+1;
  }
  const result=findUnresolvedPreRegistrationQuota(raw.subarray(boundary),proof.timezone_id,proof.thread_id,()=>Date.now()<=deadline);
  if(result.kind==='none') {
   const historical=findUnresolvedPreRegistrationQuota(raw.subarray(0,boundary),proof.timezone_id,proof.thread_id,()=>Date.now()<=deadline);
   return historical.kind==='candidate' ? {kind:'unknown'} : result;
  }
  if(result.kind!=='candidate')return result;
  if(Date.now()>deadline)return {kind:'unknown'};
  if(newStarted!==null && (result.evidence.event_at_ms<newStarted || result.evidence.event_at_ms>now))return {kind:'unknown'};
  if(db.prepare('SELECT 1 FROM codex_resume_consumed_evidence WHERE target_digest=? AND evidence_digest=?').get(codexTargetKeyDigest(proof.thread_id),result.evidence.raw_line_digest))return {kind:'none'};
  const start=boundary+result.start;
  return {kind:'candidate',evidenceId:result.evidence.raw_line_digest,registration:{...proof,registration_end_offset:String(start),registration_prefix_digest:digest(raw.subarray(0,start))}};
 } catch {return {kind:'unknown'};}
}
