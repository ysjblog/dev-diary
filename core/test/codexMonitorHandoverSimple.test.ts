import {describe,it,expect} from 'vitest';
import {openDb} from '../src/db/index.js';
import {createCodexDesktopResumeRepository} from '../src/services/codexDesktopResumeRepository.js';
import {beginMonitorHandover,finishMonitorHandover,monitorHandoverInProgress} from '../src/services/codexMonitorHandoverSimple.js';
describe('safe background service handover',()=>{
 it('blocks new dispatch until the ready replacement is confirmed',()=>{
  const db=openDb(':memory:');const repo=createCodexDesktopResumeRepository(db,()=>1000);repo.setGlobalEnabled(true);
  try {
   const token=beginMonitorHandover(db,1001);expect(repo.snapshot().enabled).toBe(false);expect(monitorHandoverInProgress(db)).toBe(true);expect(()=>repo.setGlobalEnabled(true)).toThrow('monitor_handover_in_progress');
   expect(()=>finishMonitorHandover(db,'0'.repeat(32),1002)).toThrow();expect(repo.snapshot().enabled).toBe(false);
   finishMonitorHandover(db,token,1003);expect(repo.snapshot().enabled).toBe(true);expect(monitorHandoverInProgress(db)).toBe(false);
  }finally{db.close();}
 });
 it('does not enter handover when a dispatch is in progress',()=>{
  const db=openDb(':memory:');
  try {
   const repo=createCodexDesktopResumeRepository(db,()=>1);
   repo.registerVerifiedTarget({thread_id:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',display_name:'任務',session_locator:'r0/sessions/a',timezone_id:'Asia/Taipei',timezone_authority:'node=test',registration_file_dev:'1',registration_file_ino:'2',registration_end_offset:'10',registration_prefix_digest:'a'.repeat(64)});
   const digest=repo.snapshot().targets[0]!.target_key_digest;
   db.prepare("UPDATE codex_desktop_resume_state SET active_target_digest=?,owner_id='bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',lease_token='cccccccccccccccccccccccccccccccc',lease_generation=1,acquired_at_ms=1,renewed_at_ms=1,lease_expires_at_ms=2000 WHERE id=1").run(digest);
   expect(()=>beginMonitorHandover(db,1000)).toThrow();expect(monitorHandoverInProgress(db)).toBe(false);
  }finally{db.close();}
 });
});
