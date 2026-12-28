import { it, expect } from 'vitest';
import { openDb } from '../src/db/index.js';
import { applyProgressAction, mergeProgressItems, splitProgressItem } from '../src/services/progressActions.js';
function fixture() { const db=openDb(':memory:'); db.exec(`INSERT INTO projects(id,name,root_path,tracking_status,created_at) VALUES(1,'p','/p','active','t'),(2,'q','/q','active','t'); INSERT INTO sessions(id,project_id,agent_name,model,start_time,source_log_ref) VALUES(1,1,'tool','unknown','t','fixture'); INSERT INTO progress_items(id,project_id,title,grouping,auto_status,created_at,updated_at) VALUES(1,1,'one','user','needs_confirmation','t','t'),(2,2,'other','user','in_progress','t','t'); INSERT INTO progress_turns(id,session_id,turn_key,started_at,text_state,finished,edit_state,origin_key,is_work) VALUES(1,1,'1','2026-01-01','ok',0,'unknown','1',1),(2,1,'2','2026-01-02','ok',0,'unknown','2',1); INSERT INTO progress_item_turns VALUES(1,1,'provisional'),(2,1,'provisional');`); return db; }
it('restores previous decision once and rejects stale revision',()=>{const db=fixture(); applyProgressAction(db,1,1,{action:'move',status:'in_progress',revision:0}); applyProgressAction(db,1,1,{action:'confirm',revision:1}); expect(()=>applyProgressAction(db,1,1,{action:'reject',revision:1})).toThrowError(expect.objectContaining({code:'progress_item_conflict'})); applyProgressAction(db,1,1,{action:'undo',revision:2}); expect(db.prepare('SELECT user_status,revision FROM progress_items WHERE id=1').get()).toEqual({user_status:'in_progress',revision:3}); expect(()=>applyProgressAction(db,1,1,{action:'undo',revision:3})).toThrowError(expect.objectContaining({code:'invalid_input'})); db.close();});
it('masks rejection and validates length',()=>{const db=fixture(); expect(()=>applyProgressAction(db,1,1,{action:'reject',revision:0,reason:'x'.repeat(501)})).toThrowError(expect.objectContaining({code:'invalid_input'})); applyProgressAction(db,1,1,{action:'reject',revision:0,reason:'/Users/example/private'}); expect(JSON.stringify(db.prepare('SELECT reject_reason FROM progress_items WHERE id=1').get())).not.toContain('/Users/example/private'); db.close();});
it('splits proper subset and merges with target decision preserved',()=>{const db=fixture(); expect(()=>splitProgressItem(db,1,1,{revision:0,turn_ids:[1,2]})).toThrowError(expect.objectContaining({code:'invalid_input'})); expect(()=>mergeProgressItems(db,1,1,{into_item_id:2,revision:0,into_revision:0})).toThrowError(expect.objectContaining({code:'progress_merge_invalid'})); const id=splitProgressItem(db,1,1,{revision:0,turn_ids:[2]}); applyProgressAction(db,1,1,{action:'confirm',revision:1}); mergeProgressItems(db,1,id,{into_item_id:1,revision:0,into_revision:2}); expect(db.prepare('SELECT merged_into_id FROM progress_items WHERE id=?').get(id)).toEqual({merged_into_id:1}); expect(db.prepare('SELECT user_status,changed_after_decision FROM progress_items WHERE id=1').get()).toEqual({user_status:'done',changed_after_decision:1}); expect(db.prepare('SELECT assigned_by FROM progress_item_turns WHERE turn_id=2').get()).toEqual({assigned_by:'user'}); db.close();});
it('undo keeps stored automatic evidence and original rejection',()=>{const db=fixture(); applyProgressAction(db,1,1,{action:'reject',reason:'retry',revision:0}); applyProgressAction(db,1,1,{action:'confirm',revision:1}); applyProgressAction(db,1,1,{action:'undo',revision:2}); expect(db.prepare('SELECT auto_status,user_status,reject_reason,rejected_at FROM progress_items WHERE id=1').get()).toMatchObject({auto_status:'needs_confirmation',user_status:'in_progress',reject_reason:'retry',rejected_at:expect.any(String)}); db.close();});
it('rejects self merge, merged source, bad subsets and missing items',()=>{const db=fixture(); expect(()=>mergeProgressItems(db,1,1,{into_item_id:1,revision:0,into_revision:0})).toThrowError(expect.objectContaining({code:'progress_merge_invalid'})); expect(()=>splitProgressItem(db,1,1,{revision:0,turn_ids:[1,1]})).toThrowError(expect.objectContaining({code:'invalid_input'})); expect(()=>applyProgressAction(db,1,99,{action:'confirm',revision:0})).toThrowError(expect.objectContaining({code:'progress_item_not_found'})); const id=splitProgressItem(db,1,1,{revision:0,turn_ids:[2]}); mergeProgressItems(db,1,id,{into_item_id:1,revision:0,into_revision:1}); expect(()=>mergeProgressItems(db,1,id,{into_item_id:1,revision:1,into_revision:2})).toThrowError(expect.objectContaining({code:'progress_merge_invalid'})); db.close();});
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
it('maps database busy without changing an item or adding an event',()=>{const path=join(mkdtempSync(join(tmpdir(),'progress-busy-')),'fixture.sqlite');const db=openDb(path);db.exec("INSERT INTO projects(id,name,root_path,tracking_status,created_at) VALUES(1,'p','/p','active','t'); INSERT INTO progress_items(id,project_id,title,grouping,auto_status,created_at,updated_at) VALUES(1,1,'one','user','in_progress','t','t')");const other=openDb(path);other.pragma('busy_timeout = 0');db.exec('BEGIN IMMEDIATE');try {expect(()=>applyProgressAction(other,1,1,{action:'confirm',revision:0})).toThrowError(expect.objectContaining({code:'database_busy'}));} finally {db.exec('ROLLBACK');}expect(other.prepare('SELECT user_status,revision FROM progress_items').get()).toEqual({user_status:null,revision:0});expect(other.prepare('SELECT count(*) n FROM progress_item_events').get()).toEqual({n:0});other.close();db.close();});
it('checks both merge revisions before changing assignments',()=>{const db=fixture(); const id=splitProgressItem(db,1,1,{revision:0,turn_ids:[2]}); expect(()=>mergeProgressItems(db,1,id,{into_item_id:1,revision:0,into_revision:0})).toThrowError(expect.objectContaining({code:'progress_item_conflict'}));expect(db.prepare('SELECT item_id,assigned_by FROM progress_item_turns WHERE turn_id=2').get()).toEqual({item_id:id,assigned_by:'user'});expect(db.prepare('SELECT merged_into_id FROM progress_items WHERE id=?').get(id)).toEqual({merged_into_id:null});db.close();});

it('keeps newer summary and assigns each quoted claim to its own turn',()=>{
  const db=fixture();
  db.exec("UPDATE progress_turns SET reply_text='reply',finished=1");
  const claims=[1,2,2,77].map(turn_id=>({turn_id,kind:'remaining',quote:'reply'}));
  db.prepare('UPDATE progress_items SET claims_json=?,done_text=? WHERE id=1').run(JSON.stringify(claims),'old');
  const other=splitProgressItem(db,1,1,{turn_ids:[2],revision:0});
  const load=(id:number)=>db.prepare('SELECT claims_json,done_text FROM progress_items WHERE id=?').get(id) as {claims_json:string;done_text:string|null};
  expect(JSON.parse(load(other).claims_json)).toEqual([claims[1]]);
  expect(load(1).done_text).toBeNull();
  db.prepare('UPDATE progress_items SET done_text=? WHERE id=?').run('latest',other);
  mergeProgressItems(db,1,other,{revision:0,into_item_id:1,into_revision:1});
  expect(load(1).done_text).toBe('latest');
  expect(JSON.parse(load(1).claims_json)).toEqual(claims.slice(0,2));
  db.close();
});

it('manual grouping of a provisional destination no longer blocks verified work',()=>{
  const db=fixture();
  const source=splitProgressItem(db,1,1,{revision:0,turn_ids:[2]});
  db.exec("UPDATE progress_items SET grouping='provisional' WHERE id=1");
  mergeProgressItems(db,1,source,{revision:0,into_item_id:1,into_revision:1});
  expect(db.prepare('SELECT grouping FROM progress_items WHERE id=1').pluck().get()).toBe('user');
  db.close();
});
