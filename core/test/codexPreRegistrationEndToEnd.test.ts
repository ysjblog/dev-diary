import {appendFileSync,mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';import {join} from 'node:path';import {afterEach,expect,it} from 'vitest';
import {openDb} from '../src/db/index.js';
import {beginMonitorHandover,finishMonitorHandover} from '../src/services/codexMonitorHandoverSimple.js';
import {activateResumeInventory} from '../src/services/codexResumeInventory.js';
import {resolveCodexDesktopRegistration} from '../src/services/codexDesktopSessionLookup.js';
import {preparePreRegistrationEvidence} from '../src/services/codexPreRegistrationPlan.js';
import {createCodexDesktopResumeRepository} from '../src/services/codexDesktopResumeRepository.js';
import {createCodexDesktopResumeEngine} from '../src/services/codexDesktopResumeEngine.js';
const dirs:string[]=[];afterEach(()=>{for(const d of dirs.splice(0))rmSync(d,{recursive:true,force:true});});
async function scenario(laterActivity:boolean,at=Date.parse('2026-09-09T02:00:00.000Z')){
 const root=mkdtempSync(join(tmpdir(),'resume-e2e-'));dirs.push(root);mkdirSync(join(root,'sessions'));
 const id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',path=join(root,'sessions','session.jsonl');writeFileSync(path,JSON.stringify({type:'session_meta',payload:{id}})+'\n');
 const db=openDb(':memory:'),token=beginMonitorHandover(db,1);activateResumeInventory(db,[root],token,2);finishMonitorHandover(db,token,3);
 appendFileSync(path,JSON.stringify({type:'event_msg',timestamp:'2026-09-09T00:00:00.000Z',payload:{type:'task_complete',error:{codex_error_info:'usage_limit_exceeded',message:"You've hit your usage limit. Upgrade or try again at 9:30 AM."}}})+'\n');
 const proof=resolveCodexDesktopRegistration(id,'任務',[root]),plan=preparePreRegistrationEvidence(db,proof,[root]);if(plan.kind!=='candidate')throw new Error('expected candidate');
 const now=at,repo=createCodexDesktopResumeRepository(db,()=>now);repo.registerVerifiedTarget(plan.registration,plan.evidenceId);repo.setGlobalEnabled(true);
 if(laterActivity)appendFileSync(path,JSON.stringify({type:'event_msg',payload:{type:'task_started'}})+'\n');
 let calls=0;const engine=createCodexDesktopResumeEngine(db,()=>[root],async()=>{calls++;return {accepted:true,code:'accepted'};},()=>now);await engine.tick();const target=repo.snapshot().targets[0];db.close();return {calls,target};
}
it('dispatches one due unresolved quota event registered afterwards',async()=>{expect((await scenario(false)).calls).toBe(1);});
it('never dispatches when new task activity follows registration',async()=>{expect((await scenario(true)).calls).toBe(0);});
it('reports the buffered reset time and sends nothing before it arrives',async()=>{
 const result=await scenario(false,Date.parse('2026-09-09T01:00:00.000Z'));
 expect(result.calls).toBe(0);expect(result.target).toMatchObject({state:'waiting_for_reset',reset_at_ms:Date.parse('2026-09-09T01:31:00.000Z')});
});

it('does not dispatch a new segment if its inventoried predecessor changes after registration',async()=>{
 const root=mkdtempSync(join(tmpdir(),'resume-segment-race-'));dirs.push(root);mkdirSync(join(root,'sessions'));
 const id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',old=join(root,'sessions','old.jsonl'),next=join(root,'sessions','next.jsonl');
 writeFileSync(old,JSON.stringify({type:'session_meta',timestamp:'2026-09-07T00:00:00.000Z',payload:{id}})+'\n');
 const db=openDb(':memory:'),token=beginMonitorHandover(db,1);activateResumeInventory(db,[root],token,Date.parse('2026-09-08T00:00:00.000Z'));finishMonitorHandover(db,token,Date.parse('2026-09-08T00:00:01.000Z'));
 writeFileSync(next,JSON.stringify({type:'session_meta',timestamp:'2026-09-08T01:00:00.000Z',payload:{id}})+'\n'+JSON.stringify({type:'event_msg',timestamp:'2026-09-09T00:00:00.000Z',payload:{type:'task_complete',error:{codex_error_info:'usage_limit_exceeded',message:"You've hit your usage limit. Upgrade or try again at 9:30 AM."}}})+'\n');
 const plan=preparePreRegistrationEvidence(db,resolveCodexDesktopRegistration(id,'續接',[root]),[root],Date.parse('2026-09-09T02:00:00.000Z'));if(plan.kind!=='candidate')throw new Error('expected candidate');
 const now=Date.parse('2026-09-09T02:00:00.000Z'),repo=createCodexDesktopResumeRepository(db,()=>now);repo.registerVerifiedTarget(plan.registration,plan.evidenceId);repo.setGlobalEnabled(true);
 writeFileSync(old,JSON.stringify({type:'session_meta',timestamp:'2026-09-06T00:00:00.000Z',payload:{id}})+'\n');
 let calls=0;const engine=createCodexDesktopResumeEngine(db,()=>[root],async()=>{calls++;return {accepted:true,code:'accepted'};},()=>now);await engine.tick();expect(calls).toBe(0);db.close();
});
