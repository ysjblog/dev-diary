import { describe, expect, it, vi } from 'vitest';
import { openDb } from '../src/db/index.js';
import { buildProgressSnapshot, countPendingConfirmation, knownEdit } from '../src/services/progressSnapshot.js';
import { lookBackTextHash } from '../src/services/progressLookBack.js';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
it('uses displayed status and shows sessions while excluding non-work',()=>{const db=openDb(':memory:'); db.exec(`INSERT INTO projects(id,name,root_path,tracking_status,created_at) VALUES(1,'p','/p','active','t'); INSERT INTO sessions(id,project_id,agent_name,model,start_time,source_log_ref,title,token_total) VALUES(1,1,'tool','unknown','2026-01-01','fixture','Session',100); INSERT INTO progress_items(id,project_id,title,grouping,auto_status,created_at,updated_at,openspec_change_id) VALUES(1,1,'work','provider','needs_confirmation','t','t',NULL),(2,1,'change','provisional','not_started','t','t','change'),(3,1,'chat','provisional','in_progress','t','t',NULL); INSERT INTO progress_turns(id,session_id,turn_key,started_at,request_text,reply_text,text_state,finished,edit_state,origin_key,is_work) VALUES(1,1,'1','2026-01-01','request','reply','ok',1,'unknown','1',1),(2,1,'2','2026-01-01','chat',NULL,'ok',0,'unknown','2',0); INSERT INTO progress_item_turns VALUES(1,1,'provider'),(2,3,'provisional');`); const s=buildProgressSnapshot(db,1); expect(countPendingConfirmation(db,1)).toBe(1); expect(s.columns.needs_confirmation[0]).toMatchObject({title:'work',status:'needs_confirmation',sessions:[{title:'Session',token_total:100,models:['unknown']}]}); expect(s.columns.not_started[0]).toMatchObject({title:'change',sessions:[],no_session:true}); expect(s.columns.not_started[0]!.missing_evidence).not.toContain('not_yet_grouped'); expect(s.not_work_count).toBe(1); db.close();});
it('rejected finished work is capped and sources retain warning reasons',()=>{const db=openDb(':memory:'); db.exec(`INSERT INTO projects(id,name,root_path,tracking_status,created_at) VALUES(1,'p','/p','active','t'); INSERT INTO sessions(id,project_id,agent_name,model,start_time,source_log_ref) VALUES(1,1,'tool','unknown','2026-01-01','s'); INSERT INTO progress_items(id,project_id,title,grouping,auto_status,user_status,user_status_at,rejected_at,created_at,updated_at) VALUES(1,1,'item','user','done','in_progress','2026-01-01','2026-01-01','t','t'); INSERT INTO progress_turns(id,session_id,turn_key,started_at,ended_at,text_state,finished,edit_state,origin_key,is_work) VALUES(1,1,'1','2026-01-02','2026-01-02','ok',1,'unknown','1',1); INSERT INTO progress_item_turns VALUES(1,1,'user'); INSERT INTO progress_sources(source_key,mtime,session_id,state,reason,read_at) VALUES('hash',1,1,'unreadable','read_failed','2026-01-03');`);const s=buildProgressSnapshot(db,1);expect(s.columns.needs_confirmation[0]).toMatchObject({decided_by:'evidence',status:'needs_confirmation'});expect(countPendingConfirmation(db,1)).toBe(1);expect(s.warnings).toEqual(['read_failed']);db.close();});
it('shows merged task evidence and includes conversation text only in turns',()=>{
 const root=mkdtempSync(join(tmpdir(),'snapshot-tasks-')); const db=openDb(':memory:');
 try {
  for(const [name,content] of [['a','- [x] done'],['b','- [ ] pending']]) {const dir=join(root,'openspec','changes',name!);mkdirSync(dir,{recursive:true});writeFileSync(join(dir,'tasks.md'),content!);}
  db.prepare("INSERT INTO projects(id,name,root_path,tracking_status,created_at) VALUES(1,'p',?,'active','t')").run(root);
  db.exec(`INSERT INTO sessions(id,project_id,agent_name,model,start_time,source_log_ref) VALUES(1,1,'tool','m','t','s'); INSERT INTO progress_items(id,project_id,title,grouping,auto_status,openspec_change_id,merged_into_id,created_at,updated_at) VALUES(1,1,'parent','user','in_progress','a',NULL,'t','t'),(2,1,'child','user','in_progress','b',1,'t','t'); INSERT INTO progress_turns(id,session_id,turn_key,started_at,request_text,reply_text,text_state,finished,edit_state,origin_key,is_work) VALUES(1,1,'1','t','hello','reply','ok',1,'known','1',1); INSERT INTO progress_item_turns VALUES(1,1,'user');`);
  let card=buildProgressSnapshot(db,1).columns.in_progress[0]!; expect(card.missing_evidence).toContain('openspec_tasks_unticked');expect(card.missing_evidence).not.toContain('openspec_tasks_unknown');expect(card.sessions[0]).not.toHaveProperty('requests');expect(card.sessions[0]).not.toHaveProperty('replies');expect(card.sessions[0]!.turns[0]).toMatchObject({request:'hello',reply:'reply'});
  writeFileSync(join(root,'openspec','changes','b','tasks.md'),'- [x] done'); card=buildProgressSnapshot(db,1).columns.in_progress[0]!;expect(card.missing_evidence).not.toContain('openspec_tasks_unticked');expect(card.missing_evidence).not.toContain('openspec_tasks_unknown');
  db.exec("UPDATE progress_items SET openspec_change_id='missing' WHERE id=2");card=buildProgressSnapshot(db,1).columns.in_progress[0]!;expect(card.missing_evidence).toContain('openspec_tasks_unknown');
 } finally {db.close();}
});
it('counts exactly the displayed board items without constructing a snapshot',()=>{
 const db=openDb(':memory:');try {db.exec(`INSERT INTO projects(id,name,root_path,tracking_status,created_at) VALUES(1,'p','/p','active','t'); INSERT INTO sessions(id,project_id,agent_name,model,start_time,source_log_ref) VALUES(1,1,'tool','m','t','s'); INSERT INTO progress_items(id,project_id,title,grouping,auto_status,user_status,user_status_at,rejected_at,merged_into_id,created_at,updated_at) VALUES(1,1,'rejected','user','done','in_progress','2026-01-01','2026-01-01',NULL,'t','t'),(2,1,'merged','user','needs_confirmation',NULL,NULL,NULL,1,'t','t'),(3,1,'chat','user','needs_confirmation',NULL,NULL,NULL,NULL,'t','t'),(4,1,'empty','user','needs_confirmation',NULL,NULL,NULL,NULL,'t','t'); INSERT INTO progress_turns(id,session_id,turn_key,started_at,ended_at,text_state,finished,edit_state,origin_key,is_work) VALUES(1,1,'1','2026-01-02','2026-01-02','ok',1,'known','1',1),(2,1,'2','t',NULL,'ok',0,'known','2',0); INSERT INTO progress_item_turns VALUES(1,1,'user'),(2,3,'user');`);
 const expected=buildProgressSnapshot(db,1).columns.needs_confirmation.length;expect(expected).toBe(2);const prepare=db.prepare.bind(db);const spy=vi.spyOn(db,'prepare').mockImplementation((sql:string)=>{if(sql.includes('SELECT t.*')) throw Error('snapshot constructed');return prepare(sql);});expect(countPendingConfirmation(db,1)).toBe(expected);spy.mockRestore();
 } finally {db.close();}
});
it('keeps tools and models attached to their sessions and exposes missing evidence',()=>{const db=openDb(':memory:');db.exec(`INSERT INTO projects(id,name,root_path,tracking_status,created_at) VALUES(1,'p','/p','active','t'); INSERT INTO sessions(id,project_id,agent_name,model,start_time,source_log_ref,token_total) VALUES(1,1,'tool-a','ignored','2026-01-01','a',123),(2,1,'tool-b','ignored','2026-01-02','b',456); INSERT INTO progress_items(id,project_id,title,grouping,auto_status,created_at,updated_at) VALUES(1,1,'item','provider','in_progress','t','t'); INSERT INTO progress_turns(id,session_id,turn_key,started_at,request_text,reply_text,text_state,finished,edit_state,origin_key,is_work,models_json,efforts_json) VALUES(1,1,'1','2026-01-01','hello /Users/example/private','reply','ok',1,'unknown','1',1,'["model-a"]','["high"]'),(2,2,'2','2026-01-02','hi','reply','ok',1,'unknown','2',1,'["model-b"]','[]'); INSERT INTO progress_item_turns VALUES(1,1,'provider'),(2,1,'provider');`);const card=buildProgressSnapshot(db,1).columns.in_progress[0]!;expect(card.tools).toEqual(['tool-a','tool-b']);expect(card.models).toEqual(['model-a','model-b']);expect(card.sessions).toMatchObject([{models:['model-a'],effort:['high'],token_total:123,token_scope:'whole_session'},{models:['model-b'],effort:['unknown'],token_total:456}]);expect(card.missing_evidence).toContain('no_certain_commit');expect(JSON.stringify(card)).not.toContain('/Users/example/private');db.close();});

it('keeps a delivery report pending until the user confirms, with reversible counts', async () => {
  const {applyProgressAction}=await import('../src/services/progressActions.js');
  const db=openDb(':memory:');
  try {
    db.exec(`INSERT INTO projects(id,name,root_path,tracking_status,created_at) VALUES(1,'p','/p','active','t');
      INSERT INTO sessions(id,project_id,agent_name,model,start_time,source_log_ref) VALUES(1,1,'tool','m','t','fixture');
      INSERT INTO progress_items(id,project_id,title,grouping,auto_status,created_at,updated_at,claims_json)
      VALUES(1,1,'one','provider','needs_confirmation','t','t','[{"turn_id":1,"kind":"finished","quote":"交付"}]');
      INSERT INTO progress_turns(id,session_id,turn_key,started_at,ended_at,text_state,finished,edit_state,origin_key,is_work,reply_text)
      VALUES(1,1,'a','2026-01-01','2026-01-02','ok',1,'known','a',1,'已交付');
      INSERT INTO progress_item_turns VALUES(1,1,'provider')`);
    const columns=()=>buildProgressSnapshot(db,1).columns;
    expect(columns().needs_confirmation[0]).toMatchObject({completion_reported:true,missing_evidence:expect.arrayContaining(['no_certain_commit'])});
    expect(countPendingConfirmation(db,1)).toBe(1);
    applyProgressAction(db,1,1,{action:'confirm',revision:0});
    expect(columns().done[0]).toMatchObject({completion_reported:false,decided_by:'user'});
    expect(countPendingConfirmation(db,1)).toBe(0);
    applyProgressAction(db,1,1,{action:'undo',revision:1});
    expect(columns().needs_confirmation[0]?.completion_reported).toBe(true);
    db.exec("UPDATE progress_items SET blocked_text='待實測'");
    expect(columns().needs_confirmation[0]?.completion_reported).toBe(false);
  } finally { db.close(); }
});

it('reports whether file tools edited code and whether a commit followed', () => {
  const t = (x = {}) => ({ edit_state:'known', edited_files_json:'[]', code_edited_at:null, code_edited_known_at:null, ...x });
  const edited = t({ edited_files_json:'[["r","a.ts","2026-01-02T00:00:00Z"]]', code_edited_at:'2026-01-02T00:00:00Z', code_edited_known_at:'2026-01-02T00:00:00Z' });
  expect(knownEdit([t()], [], false)).toBe('none');
  // A guessed shell edit is not a known edit.
  expect(knownEdit([t({ edit_state:'possible', code_edited_at:'2026-01-02T00:00:00Z' })], [], false)).toBe('none');
  expect(knownEdit([t({ edit_state:'unknown' })], [], false)).toBe('unknown');
  expect(knownEdit([t({ edit_state:'possible' })], [], false)).toBe('unknown');
  expect(knownEdit([t({ edited_files_json:null })], [], false)).toBe('unknown');
  expect(knownEdit([], [], false)).toBe('unknown');
  expect(knownEdit([edited], [], false)).toBe('uncommitted');
  expect(knownEdit([edited, t({ edit_state:'unknown' })], [], false)).toBe('uncommitted');
  expect(knownEdit([edited], ['2026-01-01T00:00:00Z'], false)).toBe('uncommitted');
  expect(knownEdit([edited], ['2026-01-02T08:00:01+08:00'], false)).toBe('committed');
  expect(knownEdit([edited], [], true)).toBe('committed');
});

describe('look-back conclusion on a card', () => {
  const part = (extra = {}) => ({ n:1, text:'重跑測試', kind:'must', state:'settled', turn_id:9, at:'2026-01-10T00:00:00Z', quote:'重跑全部通過', accepted:true, ...extra });
  const look = (parts: unknown[], extra: { outcome?: string; edit?: string | null; files?: string; test?: string | null; sql?: string } = {}) => {
    const db=openDb(':memory:');
    try {
      db.exec(`INSERT INTO projects(id,name,root_path,tracking_status,created_at) VALUES(1,'p','/p','active','t');
        INSERT INTO sessions(id,project_id,agent_name,model,start_time,source_log_ref) VALUES(1,1,'tool','m','t','fixture');
        INSERT INTO progress_items(id,project_id,title,done_text,next_text,grouping,auto_status,created_at,updated_at) VALUES(1,1,'one','做好','重跑測試','provider','in_progress','t','t');
        INSERT INTO progress_turns(id,session_id,turn_key,started_at,ended_at,text_state,finished,edit_state,origin_key,is_work) VALUES(1,1,'a','2026-01-01T00:00:00Z','2026-01-02T00:00:00Z','ok',1,'known','a',1);
        INSERT INTO progress_item_turns VALUES(1,1,'provider')`);
      db.prepare('UPDATE progress_turns SET code_edited_at=?,code_edited_known_at=?,edited_files_json=?,test_runs_json=?').run(extra.edit??null, extra.edit??null, extra.files??'[]',
        extra.test===undefined?'[]':JSON.stringify([{ended_at:extra.test,outcome:'failed',command_hash:'h'}]));
      const hash=lookBackTextHash({title:'one',done_text:'做好',blocked_text:null,next_text:'重跑測試'});
      db.prepare("INSERT INTO progress_look_backs(item_id,item_revision,text_hash,checked_through,outcome,parts_json,checked_at) VALUES(1,0,?,0,?,?,'2026-01-11T00:00:00Z')").run(hash,extra.outcome??'closed',JSON.stringify(parts));
      if(extra.sql) db.exec(extra.sql);
      const before=db.prepare('SELECT user_status,auto_status,revision FROM progress_items').all();
      const card=Object.values(buildProgressSnapshot(db,1).columns).flat()[0]!;
      expect(db.prepare('SELECT user_status,auto_status,revision FROM progress_items').all()).toEqual(before);
      return card.look_back;
    } finally { db.close(); }
  };
  it('gives the evidence, its date and what is still waited for', () => {
    expect(look([part(),part({quote:'較新',at:'2026-01-10T05:00:00Z'}),part({kind:'optional',accepted:false,text:'可再美化'})]))
      .toEqual({outcome:'closed',basis:'evidence',evidence_at:'2026-01-10T05:00:00Z',quote:'較新',remaining:['可再美化'],overrides_gaps:true});
    expect(look([part({kind:'watch',accepted:false,text:'觀察三天'}),part({kind:'note',accepted:false,text:'備註'})],{outcome:'verify'}))
      .toMatchObject({outcome:'verify',quote:null,remaining:['觀察三天'],overrides_gaps:false});
    expect(look([part({kind:'note',accepted:false,text:'備註'})])).toMatchObject({basis:'nothing_required',remaining:['備註'],overrides_gaps:false});
    expect(JSON.stringify(look([part({quote:'在 /Users/example/private 通過'})]))).not.toContain('/Users/example/private');
  });
  it('outranks an edit or a failed test only with a later settling turn', () => {
    const late='2026-01-12T00:00:00Z', early='2026-01-02T00:00:00Z';
    expect(look([part()],{edit:early,test:early})!.overrides_gaps).toBe(true);
    expect(look([part()],{edit:late})!.overrides_gaps).toBe(false);
    expect(look([part()],{test:late})!.overrides_gaps).toBe(false);
    expect(look([part()],{test:null})!.overrides_gaps).toBe(false);
    expect(look([part()],{files:'[["r","a.ts","x"]]'})!.overrides_gaps).toBe(false);
    expect(look([part({state:'dropped'})],{test:early})!.overrides_gaps).toBe(false);
  });
  it('stops applying after new work, changed text, a user decision, or without a finished conclusion', () => {
    expect(look([part()],{sql:"INSERT INTO progress_turns(id,session_id,turn_key,started_at,text_state,finished,edit_state,origin_key,is_work) VALUES(2,1,'b','2026-01-12T00:00:00Z','ok',1,'known','b',1); INSERT INTO progress_item_turns VALUES(2,1,'provider')"})).toBeNull();
    expect(look([part()],{sql:"UPDATE progress_items SET next_text='別的'"})).toBeNull();
    expect(look([part()],{sql:'UPDATE progress_items SET revision=1'})).toBeNull();
    expect(look([part()],{sql:"UPDATE progress_items SET user_status='in_progress',user_status_at='2026-01-03'"})).toBeNull();
    expect(look([part()],{sql:"UPDATE progress_look_backs SET parts_json='{bad'"})).toBeNull();
    expect(look([part()],{outcome:'open'})).toBeNull();
    expect(look([])).toBeNull();
    expect(look([part({accepted:false})])).toBeNull();
  });
});
