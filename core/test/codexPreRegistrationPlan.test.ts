import {appendFileSync,mkdirSync,mkdtempSync,rmSync,unlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterEach,expect,it} from 'vitest';
import {openDb} from '../src/db/index.js';
import {beginMonitorHandover} from '../src/services/codexMonitorHandoverSimple.js';
import {activateResumeInventory} from '../src/services/codexResumeInventory.js';
import {resolveCodexDesktopRegistration} from '../src/services/codexDesktopSessionLookup.js';
import {preparePreRegistrationEvidence} from '../src/services/codexPreRegistrationPlan.js';
const dirs:string[]=[];afterEach(()=>{for(const d of dirs.splice(0))rmSync(d,{recursive:true,force:true});});
it('finds only an unresolved quota event added after the authenticated inventory checkpoint',()=>{
 const root=mkdtempSync(join(tmpdir(),'resume-plan-'));dirs.push(root);mkdirSync(join(root,'sessions'));
 const id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',path=join(root,'sessions','session.jsonl');
 writeFileSync(path,JSON.stringify({type:'session_meta',payload:{id}})+'\n');const db=openDb(':memory:');
 activateResumeInventory(db,[root],beginMonitorHandover(db,1),2);
 appendFileSync(path,JSON.stringify({type:'event_msg',timestamp:'2026-09-09T00:00:00.000Z',payload:{type:'task_complete',error:{codex_error_info:'usage_limit_exceeded',message:"You've hit your usage limit. Upgrade or try again at 9:30 AM."}}})+'\n');
 const proof=resolveCodexDesktopRegistration(id,'任務',[root]);const result=preparePreRegistrationEvidence(db,proof,[root]);
 expect(result.kind).toBe('candidate');
 if(result.kind==='candidate'){expect(Number(result.registration.registration_end_offset)).toBeLessThan(Number(proof.registration_end_offset));expect(result.evidenceId).toMatch(/^[0-9a-f]{64}$/);}
 db.close();
});
it('never treats an untracked source as eligible',()=>{
 const root=mkdtempSync(join(tmpdir(),'resume-untracked-'));dirs.push(root);mkdirSync(join(root,'sessions'));const id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
 const path=join(root,'sessions','session.jsonl');writeFileSync(path,JSON.stringify({type:'session_meta',payload:{id}})+'\n');
 const db=openDb(':memory:');const proof=resolveCodexDesktopRegistration(id,'任務',[root]);
 expect(preparePreRegistrationEvidence(db,proof,[root]).kind).toBe('unknown');db.close();
});

it('keeps a visible warning when pre-registration history is unprovable without disabling future monitoring',async()=>{
 const root=mkdtempSync(join(tmpdir(),'resume-warning-'));dirs.push(root);mkdirSync(join(root,'sessions'));const id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
 writeFileSync(join(root,'sessions','session.jsonl'),JSON.stringify({type:'session_meta',payload:{id}})+'\n');const db=openDb(':memory:');
 const {createCodexDesktopResumeRepository}=await import('../src/services/codexDesktopResumeRepository.js');const repo=createCodexDesktopResumeRepository(db,()=>100);
 const snapshot=repo.registerVerifiedTarget(resolveCodexDesktopRegistration(id,'任務',[root]),undefined,true);
 expect(snapshot.targets[0]).toMatchObject({enabled:true,pre_registration_history_unknown:true});db.close();
});

it('marks an unresolved failure already present at activation as unknown instead of silently ignoring it',()=>{
 const root=mkdtempSync(join(tmpdir(),'resume-legacy-'));dirs.push(root);mkdirSync(join(root,'sessions'));const id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
 const path=join(root,'sessions','session.jsonl');writeFileSync(path,JSON.stringify({type:'session_meta',payload:{id}})+'\n'+JSON.stringify({type:'event_msg',timestamp:'2026-09-09T00:00:00.000Z',payload:{type:'task_complete',error:{codex_error_info:'usage_limit_exceeded',message:"You've hit your usage limit. Upgrade or try again at 9:30 AM."}}})+'\n');
 const db=openDb(':memory:');activateResumeInventory(db,[root],beginMonitorHandover(db,1),2);const proof=resolveCodexDesktopRegistration(id,'任務',[root]);
 expect(preparePreRegistrationEvidence(db,proof,[root]).kind).toBe('unknown');db.close();
});

it('accepts a new unique session created after activation but rejects one with an older start',()=>{
 const root=mkdtempSync(join(tmpdir(),'resume-new-session-'));dirs.push(root);mkdirSync(join(root,'sessions'));const db=openDb(':memory:');
 const activation=Date.parse('2026-09-08T00:00:00.000Z');activateResumeInventory(db,[root],beginMonitorHandover(db,1),activation);
 const id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',path=join(root,'sessions','new.jsonl');
 const q=JSON.stringify({type:'event_msg',timestamp:'2026-09-09T00:00:00.000Z',payload:{type:'task_complete',error:{codex_error_info:'usage_limit_exceeded',message:"You've hit your usage limit. Upgrade or try again at 9:30 AM."}}})+'\n';
 const write=(timestamp:string)=>writeFileSync(path,JSON.stringify({type:'session_meta',timestamp,payload:{id}})+'\n'+q);
 write('2026-09-08T01:00:00.000Z');expect(preparePreRegistrationEvidence(db,resolveCodexDesktopRegistration(id,'新任務',[root]),[root],Date.parse('2026-09-09T02:00:00.000Z')).kind).toBe('candidate');
 writeFileSync(path,JSON.stringify({type:'session_meta',timestamp:'2026-09-08T01:00:00.000Z',payload:{id}})+'\n'+q.replace('2026-09-09T00:00:00.000Z','2026-09-07T00:00:00.000Z'));
 expect(preparePreRegistrationEvidence(db,resolveCodexDesktopRegistration(id,'新任務',[root]),[root],Date.parse('2026-09-09T02:00:00.000Z')).kind).toBe('unknown');
 write('2026-09-07T01:00:00.000Z');expect(preparePreRegistrationEvidence(db,resolveCodexDesktopRegistration(id,'新任務',[root]),[root],Date.parse('2026-09-09T02:00:00.000Z')).kind).toBe('unknown');db.close();
});

it('rejects an inventoried session copied to a new path with its old start',()=>{
 const root=mkdtempSync(join(tmpdir(),'resume-copy-'));dirs.push(root);mkdirSync(join(root,'sessions'));const db=openDb(':memory:');
 const id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',old=join(root,'sessions','old.jsonl'),newPath=join(root,'sessions','new.jsonl');
 writeFileSync(old,JSON.stringify({type:'session_meta',timestamp:'2026-09-07T00:00:00.000Z',payload:{id}})+'\n');
 const activation=Date.parse('2026-09-08T00:00:00.000Z');activateResumeInventory(db,[root],beginMonitorHandover(db,1),activation);
 writeFileSync(newPath,JSON.stringify({type:'session_meta',timestamp:'2026-09-07T00:00:00.000Z',payload:{id}})+'\n');
 expect(()=>resolveCodexDesktopRegistration(id,'複製',[root])).toThrow();db.close();
});

it('accepts a proven newer segment of an inventoried thread in the same store',()=>{
 const root=mkdtempSync(join(tmpdir(),'resume-segment-'));dirs.push(root);mkdirSync(join(root,'sessions'));const db=openDb(':memory:');
 const id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',old=join(root,'sessions','old.jsonl'),newPath=join(root,'sessions','new.jsonl');
 writeFileSync(old,JSON.stringify({type:'session_meta',timestamp:'2026-09-07T00:00:00.000Z',payload:{id}})+'\n');
 const activation=Date.parse('2026-09-08T00:00:00.000Z');activateResumeInventory(db,[root],beginMonitorHandover(db,1),activation);
 writeFileSync(newPath,JSON.stringify({type:'session_meta',timestamp:'2026-09-08T01:00:00.000Z',payload:{id}})+'\n'+JSON.stringify({type:'event_msg',timestamp:'2026-09-09T00:00:00.000Z',payload:{type:'task_complete',error:{codex_error_info:'usage_limit_exceeded',message:"You've hit your usage limit. Upgrade or try again at 9:30 AM."}}})+'\n');
 const proof=resolveCodexDesktopRegistration(id,'續接',[root]);expect(preparePreRegistrationEvidence(db,proof,[root],Date.parse('2026-09-09T02:00:00.000Z')).kind).toBe('candidate');db.close();
});

it('rejects a newer segment when the inventoried predecessor is no longer verifiable',()=>{
 const root=mkdtempSync(join(tmpdir(),'resume-missing-segment-'));dirs.push(root);mkdirSync(join(root,'sessions'));const db=openDb(':memory:');
 const id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',old=join(root,'sessions','old.jsonl'),next=join(root,'sessions','new.jsonl');
 writeFileSync(old,JSON.stringify({type:'session_meta',timestamp:'2026-09-07T00:00:00.000Z',payload:{id}})+'\n');
 activateResumeInventory(db,[root],beginMonitorHandover(db,1),Date.parse('2026-09-08T00:00:00.000Z'));unlinkSync(old);
 writeFileSync(next,JSON.stringify({type:'session_meta',timestamp:'2026-09-08T01:00:00.000Z',payload:{id}})+'\n'+JSON.stringify({type:'event_msg',timestamp:'2026-09-09T00:00:00.000Z',payload:{type:'task_complete',error:{codex_error_info:'usage_limit_exceeded',message:"You've hit your usage limit. Upgrade or try again at 9:30 AM."}}})+'\n');
 const proof=resolveCodexDesktopRegistration(id,'續接',[root]);expect(preparePreRegistrationEvidence(db,proof,[root],Date.parse('2026-09-09T02:00:00.000Z')).kind).toBe('unknown');db.close();
});
