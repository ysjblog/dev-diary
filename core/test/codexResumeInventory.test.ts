import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { captureResumeInventory, verifyResumeInventoryPrefix } from '../src/services/codexResumeInventory.js';
const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir,{recursive:true,force:true}); });
function fixture() {
 const root=mkdtempSync(join(tmpdir(),'resume-inventory-'));dirs.push(root);mkdirSync(join(root,'sessions'));
 const path=join(root,'sessions','session.jsonl');writeFileSync(path,'{"type":"session_meta","payload":{"id":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"}}\n');return {root,path};
}
it('captures per-file checkpoint and verifies a later append',()=>{
 const {root,path}=fixture();const inventory=captureResumeInventory([root]);expect(inventory).toHaveLength(1);
 appendFileSync(path,'{"type":"event_msg"}\n');expect(verifyResumeInventoryPrefix(path,inventory[0]!)).toBe(true);
});
it('rejects same-inode prefix rewrite and truncation',()=>{
 const {root,path}=fixture();const inventory=captureResumeInventory([root]);
 writeFileSync(path,'{"type":"session_xxxx"}\n');expect(verifyResumeInventoryPrefix(path,inventory[0]!)).toBe(false);
 writeFileSync(path,'');expect(verifyResumeInventoryPrefix(path,inventory[0]!)).toBe(false);
});
it('fails closed on an incomplete session line',()=>{
 const {root,path}=fixture();appendFileSync(path,'{"unfinished":');expect(()=>captureResumeInventory([root])).toThrow();
});

it('activates only under the exact active handover fence and does not overwrite the original checkpoints', async()=>{
 const {root,path}=fixture();const {openDb}=await import('../src/db/index.js');
 const {beginMonitorHandover,finishMonitorHandover}=await import('../src/services/codexMonitorHandoverSimple.js');
 const {activateResumeInventory}=await import('../src/services/codexResumeInventory.js');
 const db=openDb(':memory:');expect(()=>activateResumeInventory(db,[root],'f'.repeat(32),1)).toThrow();
 const token=beginMonitorHandover(db,1);activateResumeInventory(db,[root],token,2);
 const first=db.prepare('SELECT * FROM codex_resume_inventory').all();expect(first).toHaveLength(1);
 appendFileSync(path,'{"new":true}\n');activateResumeInventory(db,[root],token,3);
 expect(db.prepare('SELECT * FROM codex_resume_inventory').all()).toEqual(first);
 finishMonitorHandover(db,token,4);db.close();
});
