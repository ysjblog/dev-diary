import {describe,it,expect} from 'vitest';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';import {join} from 'node:path';
import {openDb} from '../src/db/index.js';
import {beginMonitorHandover} from '../src/services/codexMonitorHandoverSimple.js';
import {writeHandoverReadiness} from '../src/services/codexMonitorReady.js';
describe('handover readiness',()=>{
 it('publishes readiness only for an intact pending handover',()=>{
  const dir=mkdtempSync(join(tmpdir(),'devdiary-ready-')),db=openDb(':memory:');
  try {
   expect(writeHandoverReadiness(db,dir,':memory:',123,'start')).toBe(false);
   const token=beginMonitorHandover(db,1000);
   expect(writeHandoverReadiness(db,dir,':memory:',123,'start')).toBe(true);
   const ready=JSON.parse(readFileSync(join(dir,'codex-monitor-ready.json'),'utf8'));
   expect(ready).toMatchObject({version:1,token,pid:123});expect(ready.database).toMatch(/^[a-f0-9]{64}$/);expect(ready.start).toMatch(/^[a-f0-9]{64}$/);
   db.prepare('UPDATE codex_desktop_resume_state SET revision=revision+1 WHERE id=1').run();
   expect(writeHandoverReadiness(db,dir,':memory:',123,'start')).toBe(false);
  } finally {db.close();rmSync(dir,{recursive:true,force:true});}
 });
});
