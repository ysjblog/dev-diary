import { describe, it, expect } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from '../src/server.js';
import { listenOnLoopback } from './support/listenOnLoopback.js';
import { openDb } from '../src/db/index.js';
import { createCodexDesktopResumeRepository } from '../src/services/codexDesktopResumeRepository.js';
import { captureTargetMonitoring, readTargetMonitoring, writeTargetMonitoring, processStart, createTargetMonitoringObserver } from '../src/services/codexTargetMonitoring.js';

const id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
function setup() {
  const db = openDb(':memory:'); const repo = createCodexDesktopResumeRepository(db, () => 1000);
  const reg = {thread_id:id,display_name:'任務',session_locator:'r0/sessions/a.jsonl',timezone_id:'Asia/Taipei',timezone_authority:'node=test',registration_file_dev:'1',registration_file_ino:'2',registration_end_offset:'10',registration_prefix_digest:'a'.repeat(64)};
  repo.registerVerifiedTarget(reg); repo.setGlobalEnabled(true);
  return {db,repo,digest:repo.snapshot().targets[0]!.target_key_digest};
}
describe('per-target monitoring evidence', () => {
  it('requires the exact current registration, database and live worker', () => {
    const dir=mkdtempSync(join(tmpdir(),'devdiary-target-check-')); const {db,repo,digest}=setup();
    try {
      const proof=captureTargetMonitoring(db,digest); expect(proof).not.toBeNull();
      writeTargetMonitoring(dir,':memory:',{pid:123,start:'test-start'},[{...proof!,status:'success',checked_at_ms:1000}],1000);
      const read=(now=1001,start='test-start',dbPath=':memory:')=>readTargetMonitoring(dir,db,dbPath,now,()=>start);
      expect(read()[digest]).toEqual({status:'success',checked_at_ms:1000});
      expect(read(181001)[digest]).toBeUndefined();
      expect(read(999)[digest]).toBeUndefined();
      expect(read(1001,'other')[digest]).toBeUndefined();
      expect(read(1001,'test-start','another.db')[digest]).toBeUndefined();
      repo.patchTarget(id,{enabled:false}); repo.patchTarget(id,{enabled:true});
      expect(read()[digest]).toBeUndefined();
    } finally {db.close();rmSync(dir,{recursive:true,force:true});}
  });
  it('invalidates a previous result while a new check is running and rejects changed registration',()=>{
    const dir=mkdtempSync(join(tmpdir(),'devdiary-target-race-'));const {db,repo,digest}=setup();
    try {
      let now=1000;const observer=createTargetMonitoringObserver(db,dir,':memory:',{pid:123,start:'start'},()=>now);
      let token=observer.begin(digest)!;observer.finish(token,'success');
      const read=()=>readTargetMonitoring(dir,db,':memory:',now,()=> 'start');
      expect(read()[digest]?.status).toBe('success');
      now++;token=observer.begin(digest)!;expect(read()[digest]).toBeUndefined();
      repo.patchTarget(id,{enabled:false});repo.patchTarget(id,{enabled:true});observer.finish(token,'success');
      expect(read()[digest]).toBeUndefined();
    } finally {db.close();rmSync(dir,{recursive:true,force:true});}
  });
  it('exposes an observation only for a target checked by the current worker', async () => {
    const dir=mkdtempSync(join(tmpdir(),'devdiary-target-api-'));const {db,digest}=setup();
    const server=await listenOnLoopback(createServer(db,{dbPath:':memory:',resumeHeartbeatDir:dir}));
    try {
      const address=server.address();if(!address||typeof address==='string')throw new Error('listen failed');
      const get=async()=>((await (await fetch(`http://127.0.0.1:${address.port}/api/codex/desktop-resume`)).json()) as any).codex_desktop_resume.targets[0].monitor_check;
      expect(await get()).toBeNull();
      const start=processStart(process.pid);expect(start).toBeTruthy();const now=Date.now();
      writeTargetMonitoring(dir,':memory:',{pid:process.pid,start:start!},[{...captureTargetMonitoring(db,digest)!,status:'success',checked_at_ms:now}],now);
      expect(await get()).toEqual({status:'success',checked_at_ms:now});
    } finally {await new Promise<void>((resolve,reject)=>server.close(err=>err?reject(err):resolve()));db.close();rmSync(dir,{recursive:true,force:true});}
  });
  it('fails closed for corrupt evidence and absent worker identity', () => {
    const dir=mkdtempSync(join(tmpdir(),'devdiary-target-check-')); const {db,digest}=setup();
    try {
      const proof=captureTargetMonitoring(db,digest)!;
      writeTargetMonitoring(dir,':memory:',{pid:123,start:'start'},[{...proof,status:'failed',checked_at_ms:1000}],1000);
      expect(readTargetMonitoring(dir,db,':memory:',1001,()=>null)).toEqual({});
      writeFileSync(join(dir,'codex-target-monitoring.json'),'{');
      expect(readTargetMonitoring(dir,db,':memory:',1001,()=> 'start')).toEqual({});
    } finally {db.close();rmSync(dir,{recursive:true,force:true});}
  });
});
