import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, readSync } from 'node:fs';
import { relative, resolve, sep } from 'node:path';
import type { DB } from '../db/index.js';
import { readMonitorHandoverToken } from './codexMonitorHandoverSimple.js';
import { codexTargetKeyDigest } from './codexDesktopResumeContracts.js';

const MAX_FILES=100_000, MAX_DEPTH=12, MAX_SIZE=1024*1024*1024, DEADLINE_MS=30_000;
export interface InventoryCheckpoint { locator:string; dev:string; ino:string; offset:number; prefixDigest:string; sessionDigest:string; sessionStartedAt:number|null }

function hashPrefix(fd:number, size:number, check:()=>void=()=>{}):{digest:string;last:number|null} {
 const hash=createHash('sha256');const buffer=Buffer.allocUnsafe(64*1024);let offset=0;let last:number|null=null;
 while(offset<size) {check();const n=readSync(fd,buffer,0,Math.min(buffer.length,size-offset),offset);if(n<=0)throw new Error('inventory_incomplete');hash.update(buffer.subarray(0,n));last=buffer[n-1]!;offset+=n;}
 return {digest:hash.digest('hex'),last};
}

export function captureResumeInventory(roots:string[],clock:()=>number=Date.now):InventoryCheckpoint[] {
 if(!roots.length)throw new Error('inventory_incomplete');
 const deadline=clock()+DEADLINE_MS, items:InventoryCheckpoint[]=[];let seen=0;
 const check=()=>{if(clock()>deadline)throw new Error('inventory_incomplete');};
 const visit=(base:string,index:number,path:string,depth:number):void=>{
  check();if(depth>MAX_DEPTH)throw new Error('inventory_incomplete');const st=lstatSync(path);
  if(st.isSymbolicLink())return;
  if(st.isDirectory()){for(const child of readdirSync(path))visit(base,index,resolve(path,child),depth+1);return;}
  if(!st.isFile()||!path.endsWith('.jsonl'))return;
  if(++seen>MAX_FILES)throw new Error('inventory_incomplete');
  const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW);
  try {
   const before=fstatSync(fd,{bigint:true});if(!before.isFile()||before.size>BigInt(MAX_SIZE))throw new Error('inventory_incomplete');
   const size=Number(before.size), hash=hashPrefix(fd,size,check);
   const prefix=Buffer.alloc(Math.min(size,512*1024)),count=readSync(fd,prefix,0,prefix.length,0),newline=prefix.indexOf(10,0);
   if(count!==prefix.length||newline<0)throw new Error('inventory_incomplete');
   let meta:any;try{meta=JSON.parse(prefix.subarray(0,newline).toString('utf8'));}catch{throw new Error('inventory_incomplete');}
   if(meta?.type!=='session_meta'||typeof meta?.payload?.id!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(meta.payload.id))throw new Error('inventory_incomplete');
   const parsedStart=typeof meta.timestamp==='string'?Date.parse(meta.timestamp):NaN;
   const sessionStartedAt=Number.isSafeInteger(parsedStart)&&parsedStart>=0&&new Date(parsedStart).toISOString()===meta.timestamp?parsedStart:null;
   const after=fstatSync(fd,{bigint:true});check();
   if((size>0&&hash.last!==10)||before.dev!==after.dev||before.ino!==after.ino||before.size!==after.size||before.mtimeNs!==after.mtimeNs)throw new Error('inventory_incomplete');
   const rel=relative(base,path);if(!rel||rel.startsWith(`..${sep}`)||rel==='..')throw new Error('inventory_incomplete');
   items.push({locator:`r${index}/${rel.split(sep).join('/')}`,dev:before.dev.toString(),ino:before.ino.toString(),offset:size,prefixDigest:hash.digest,sessionDigest:codexTargetKeyDigest(meta.payload.id),sessionStartedAt});
  } finally {closeSync(fd);}
 };
 roots.forEach((root,index)=>{const base=resolve(root),st=lstatSync(base);if(!st.isDirectory()||st.isSymbolicLink())throw new Error('inventory_incomplete');
  for(const area of ['sessions','archived_sessions']){
   const path=resolve(base,area);
   try { lstatSync(path); } catch(e) { if((e as NodeJS.ErrnoException).code==='ENOENT')continue;throw e; }
   visit(base,index,path,1);
  }
 });check();return items;
}

export function verifyResumeInventoryPrefix(path:string,item:InventoryCheckpoint,withinDeadline:()=>boolean=()=>true):boolean {
 let fd:number|undefined;
 try {
  if(!Number.isSafeInteger(item.offset)||item.offset<0||item.offset>MAX_SIZE||!/^[a-f0-9]{64}$/.test(item.prefixDigest))return false;
  fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW);const before=fstatSync(fd,{bigint:true});
  if(!before.isFile()||before.dev.toString()!==item.dev||before.ino.toString()!==item.ino||before.size<BigInt(item.offset))return false;
  const hash=hashPrefix(fd,item.offset,()=>{if(!withinDeadline())throw new Error('inventory_incomplete');}),after=fstatSync(fd,{bigint:true});
  return before.dev===after.dev&&before.ino===after.ino&&before.size===after.size&&before.mtimeNs===after.mtimeNs&&hash.digest===item.prefixDigest;
 } catch {return false;} finally {if(fd!==undefined)closeSync(fd);}
}

/** Call only after independently proving that every old background worker has exited. */
export function activateResumeInventory(db:DB,roots:string[],token:string,now:number):void {
 if(!Number.isSafeInteger(now)||now<0||readMonitorHandoverToken(db)!==token)throw new Error('inventory_fence_invalid');
 const key='codex_resume_inventory_v1';
 const rootsDigest=createHash('sha256').update(JSON.stringify(roots.map(root=>resolve(root)))).digest('hex');
 const previous=db.prepare('SELECT value FROM schema_meta WHERE key=?').get(key) as {value:string}|undefined;
 if(previous){let marker:any;try{marker=JSON.parse(previous.value);}catch{throw new Error('inventory_roots_changed');}if(marker?.rootsDigest!==rootsDigest||!Number.isSafeInteger(marker.activatedAt))throw new Error('inventory_roots_changed');return;}
 const items=captureResumeInventory(roots);
 db.transaction(()=>{
  if(readMonitorHandoverToken(db)!==token)throw new Error('inventory_fence_invalid');
  if(db.prepare('SELECT 1 FROM schema_meta WHERE key=?').get(key))throw new Error('inventory_changed');
  const insert=db.prepare('INSERT INTO codex_resume_inventory (locator,file_dev,file_ino,end_offset,prefix_digest,session_digest,session_started_at_ms) VALUES (?,?,?,?,?,?,?)');
  for(const item of items)insert.run(item.locator,item.dev,item.ino,item.offset,item.prefixDigest,item.sessionDigest,item.sessionStartedAt);
  db.prepare('INSERT INTO schema_meta(key,value) VALUES (?,?)').run(key,JSON.stringify({rootsDigest,activatedAt:now}));
 }).immediate();
}

export function isResumeInventoryReady(db:DB,roots:string[]):boolean {
 try {
  if(!roots.length)return false;
  const record=db.prepare("SELECT value FROM schema_meta WHERE key='codex_resume_inventory_v1'").get() as {value:string}|undefined;
  const marker=JSON.parse(record?.value??'') as {rootsDigest?:string;activatedAt?:number};
  return marker.rootsDigest===createHash('sha256').update(JSON.stringify(roots.map(root=>resolve(root)))).digest('hex')
    && Number.isSafeInteger(marker.activatedAt) && marker.activatedAt!>=0 && marker.activatedAt!<=Date.now();
 } catch {return false;}
}
