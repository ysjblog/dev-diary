import {execFileSync} from 'node:child_process';import {mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';import {join} from 'node:path';import {afterEach,expect,it} from 'vitest';
import {openDb} from '../src/db/index.js';import {beginMonitorHandover,finishMonitorHandover} from '../src/services/codexMonitorHandoverSimple.js';
const dirs:string[]=[];afterEach(()=>{for(const d of dirs.splice(0))rmSync(d,{recursive:true,force:true});});
it('initializes the inventory helper in an isolated home while the handover fence is held',()=>{
 const home=mkdtempSync(join(tmpdir(),'resume-helper-'));dirs.push(home);mkdirSync(join(home,'.codex','sessions'),{recursive:true});
 writeFileSync(join(home,'.codex','sessions','a.jsonl'),'{"type":"session_meta","payload":{"id":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"}}\n');
 const dbPath=join(home,'Library','Application Support','DevDiary','DevDiary.sqlite');const db=openDb(dbPath);const token=beginMonitorHandover(db,1);
 const output=execFileSync(process.execPath,['./node_modules/tsx/dist/cli.mjs','src/monitorInventory.ts',token],{cwd:process.cwd(),env:{HOME:home,PATH:'/usr/bin:/bin:/usr/sbin:/sbin'},encoding:'utf8',timeout:40_000});
 expect(output).toBe('');expect(db.prepare('SELECT COUNT(*) AS n FROM codex_resume_inventory').get()).toEqual({n:1});finishMonitorHandover(db,token,2);db.close();
});
