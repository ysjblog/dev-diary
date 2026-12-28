import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { openDb } from '../src/db/index.js';
import { createCodexDesktopResumeRepository } from '../src/services/codexDesktopResumeRepository.js';
import { createCodexDesktopResumeEngine } from '../src/services/codexDesktopResumeEngine.js';
import { resolveCodexDesktopRegistration } from '../src/services/codexDesktopSessionLookup.js';
const dirs:string[]=[]; afterEach(()=>{for(const dir of dirs.splice(0))rmSync(dir,{recursive:true,force:true});});
it('does not resend a consumed event after unregistering and re-registering',async()=>{
 const root=mkdtempSync(join(tmpdir(),'resume-ledger-'));dirs.push(root);mkdirSync(join(root,'sessions'));
 const id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';const path=join(root,'sessions','target.jsonl');
 writeFileSync(path,JSON.stringify({type:'session_meta',payload:{id}})+'\n');
 const proof=resolveCodexDesktopRegistration(id,'任務',[root]);
 appendFileSync(path,JSON.stringify({type:'event_msg',timestamp:'2026-09-09T00:00:00.000Z',payload:{type:'task_complete',error:{codex_error_info:'usage_limit_exceeded',message:"You've hit your usage limit. Upgrade or try again at 9:30 AM."}}})+'\n');
 const now=Date.parse('2026-09-09T02:00:00.000Z');const db=openDb(':memory:');const repo=createCodexDesktopResumeRepository(db,()=>now);repo.registerVerifiedTarget(proof);repo.setGlobalEnabled(true);
 let calls=0;const dispatch=async()=>{calls++;return {accepted:true,code:'accepted'};};
 expect(await createCodexDesktopResumeEngine(db,()=>[root],dispatch,()=>now).tick()).toBe('resumed');
 repo.deleteTarget(id);repo.registerVerifiedTarget(proof);
 await createCodexDesktopResumeEngine(db,()=>[root],dispatch,()=>now).tick();
 expect(calls).toBe(1);db.close();
});

it('background worker rejects a database missing the durable evidence ledger',async()=>{
 const root=mkdtempSync(join(tmpdir(),'resume-missing-ledger-'));dirs.push(root);const path=join(root,'db.sqlite');
 const db=openDb(path);db.exec('DROP TABLE codex_resume_consumed_evidence');db.close();
 const {openBackgroundDb}=await import('../src/db/index.js');
 expect(()=>openBackgroundDb(path)).toThrow('background_database_requires_core_initialization');
});
