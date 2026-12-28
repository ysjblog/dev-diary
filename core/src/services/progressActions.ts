import type { DB } from '../db/index.js';
import { maskConversationText } from './maskConversationText.mjs';
import { calculateProgressStatus, readFullPasses, displayedProgressStatus, type ProgressStatus, type StatusTurn } from './progressStatus.js';
import { fileLinkedCommits, readProjectCommits } from './progressFileLink.js';

type Code = 'progress_item_conflict' | 'progress_merge_invalid' | 'progress_item_not_found' | 'database_busy' | 'invalid_input';
export class ProgressActionError extends Error { constructor(public code: Code) { super(code); } }
const fail = (code: Code): never => { throw new ProgressActionError(code); };
type Item = { id:number; project_id:number; title:string; grouping:string; auto_status:string; user_status:string|null; user_status_at:string|null; reject_reason:string|null; rejected_at:string|null; changed_after_decision:number; waiting_since:string|null; merged_into_id:number|null; revision:number; openspec_change_id:string|null; claims_json:string; done_text:string|null; blocked_text:string|null; next_text:string|null };
type Turn = StatusTurn & { id:number; test_runs_json:string; is_work:number };
const statuses: string[] = ['not_started','in_progress','needs_confirmation','done'];
const validId = (n: unknown): n is number => Number.isSafeInteger(n) && (n as number)>0;
const validRevision = (n: unknown): n is number => Number.isSafeInteger(n) && (n as number)>=0;
function tx<T>(db:DB, fn:()=>T):T { try { return db.transaction(fn).immediate(); } catch(e) { if (typeof e === 'object' && e !== null && 'code' in e && typeof e.code === 'string' && (e.code.startsWith('SQLITE_BUSY') || e.code.startsWith('SQLITE_LOCKED'))) return fail('database_busy'); throw e; } }
function item(db:DB, project:number, id:number):Item { const row=db.prepare('SELECT * FROM progress_items WHERE id=? AND project_id=?').get(id,project) as Item|undefined; if (!row || row.merged_into_id !== null) return fail('progress_item_not_found'); return row; }
function check(row:Item, revision:number) { if(row.revision!==revision) fail('progress_item_conflict'); }
function event(db:DB, id:number, action:string, state:unknown, reason:string|null, now:string) { db.prepare('INSERT INTO progress_item_events(item_id,action,previous_state_json,reason,created_at) VALUES(?,?,?,?,?)').run(id,action,JSON.stringify(state),reason,now); }
function prior(i:Item) { return { user_status:i.user_status,user_status_at:i.user_status_at,reject_reason:i.reject_reason,rejected_at:i.rejected_at,changed_after_decision:i.changed_after_decision,waiting_since:i.waiting_since }; }
export function recalculateStoredProgress(db:DB, id:number, now:string):void {
  const i=db.prepare('SELECT * FROM progress_items WHERE id=?').get(id) as Item;
  const turns=db.prepare('SELECT t.* FROM progress_turns t JOIN progress_item_turns it ON it.turn_id=t.id WHERE it.item_id=? AND t.is_work=1').all(id) as Turn[];
  const commits=db.prepare('SELECT c.certainty,c.committed_at FROM progress_commits c JOIN progress_item_turns it ON it.turn_id=c.turn_id WHERE it.item_id=? AND c.project_id=?').all(id,i.project_id) as {certainty:string;committed_at:string}[];
  const related=db.prepare('WITH RECURSIVE descendants(id,openspec_change_id) AS (SELECT id,openspec_change_id FROM progress_items WHERE id=? UNION SELECT p.id,p.openspec_change_id FROM progress_items p JOIN descendants d ON p.merged_into_id=d.id) SELECT 1 FROM descendants WHERE openspec_change_id IS NOT NULL LIMIT 1').get(id);
  const treeCleanAt=(db.prepare('SELECT progress_tree_clean_at AS t FROM projects WHERE id=?').get(i.project_id) as {t:string|null}|undefined)?.t??null;
  const calculated=calculateProgressStatus({file_linked:!!fileLinkedCommits(turns,readProjectCommits(db,i.project_id)),tree_clean_at:treeCleanAt,full_passes:readFullPasses(db,i.project_id),turns:turns.map(t=>({...t,test_runs:JSON.parse(t.test_runs_json)})),commits,grouping:i.grouping,claims:JSON.parse(i.claims_json),tasks:null}).status;
  // OpenSpec task counts are not stored; never infer that unknown tasks are complete.
  const status = related && calculated === 'done' ? 'needs_confirmation' : calculated;
  const latest=turns.filter(t=>t.finished && t.ended_at).map(t=>t.ended_at!).sort().at(-1) ?? null;
  const displayed=displayedProgressStatus({...i,auto_status:status,latest_finished_at:latest});
  db.prepare('UPDATE progress_items SET auto_status=?,waiting_since=? WHERE id=?').run(status,displayed==='needs_confirmation' ? i.waiting_since ?? now : null,id);
}
export type ProgressAction = { action:'confirm'|'reject'|'undo'|'move'; revision:number; reason?:string; status?:ProgressStatus };
export function applyProgressAction(db:DB, projectId:number, itemId:number, input:ProgressAction):void {
  if (!validId(projectId)||!validId(itemId)||!input||!validRevision(input.revision)||!['confirm','reject','undo','move'].includes(input.action)|| (input.reason!==undefined && (typeof input.reason!=='string'||input.reason.length>500)) || (input.action==='move' && !statuses.includes(input.status as string))) fail('invalid_input');
  let reason:string|null=null; if(input.action==='reject' && input.reason!==undefined) { const masked=maskConversationText(input.reason); if(masked.ok) reason=masked.value; else fail('invalid_input'); }
  tx(db,()=>{const i=item(db,projectId,itemId); check(i,input.revision); const now=new Date().toISOString();
    if(input.action==='undo') { const e=db.prepare('SELECT action,previous_state_json FROM progress_item_events WHERE item_id=? AND action IN (\'confirm\',\'reject\',\'move\',\'undo\') ORDER BY id DESC LIMIT 1').get(itemId) as {action:string;previous_state_json:string}|undefined; if(!e||e.action==='undo') return fail('invalid_input'); const p=JSON.parse(e.previous_state_json) as ReturnType<typeof prior>; event(db,itemId,'undo',prior(i),null,now); db.prepare('UPDATE progress_items SET user_status=?,user_status_at=?,reject_reason=?,rejected_at=?,changed_after_decision=?,waiting_since=?,revision=revision+1,updated_at=? WHERE id=?').run(p.user_status,p.user_status_at,p.reject_reason,p.rejected_at,p.changed_after_decision,p.waiting_since,now,itemId); const latest=db.prepare('SELECT MAX(t.ended_at) AS at FROM progress_turns t JOIN progress_item_turns it ON it.turn_id=t.id WHERE it.item_id=? AND t.is_work=1 AND t.finished=1').get(itemId) as {at:string|null}; const displayed=displayedProgressStatus({...i,...p,latest_finished_at:latest.at}); db.prepare('UPDATE progress_items SET waiting_since=? WHERE id=?').run(displayed==='needs_confirmation' ? p.waiting_since ?? now : null,itemId); return; }
    const status=input.action==='confirm'?'done':input.action==='reject'?'in_progress':input.status!;
    event(db,itemId,input.action,prior(i),reason,now);
    db.prepare('UPDATE progress_items SET user_status=?,user_status_at=?,reject_reason=?,rejected_at=?,changed_after_decision=0,waiting_since=?,revision=revision+1,updated_at=? WHERE id=?').run(status,now,reason,input.action==='reject'?now:null,status==='needs_confirmation'?now:null,now,itemId);
  });
}
function ownedEvidence(db: DB, item: Item) {
  const turns = db.prepare(`SELECT t.id,t.started_at,t.reply_text FROM progress_turns t
    JOIN progress_item_turns a ON a.turn_id=t.id WHERE a.item_id=? AND t.is_work=1
    ORDER BY t.started_at DESC,t.id DESC`).all(item.id) as {id:number;started_at:string;reply_text:string|null}[];
  const replies = new Map(turns.map(t => [t.id,t.reply_text]));
  const claims: {turn_id:number;kind:string;quote:string}[] = JSON.parse(item.claims_json);
  const seen = new Set<string>();
  const valid = claims.filter(c => {
    if (!c || !['finished','remaining','not_started'].includes(c.kind) || typeof c.quote !== 'string' ||
        !c.quote.trim() || !replies.get(c.turn_id)?.includes(c.quote)) return false;
    const key = JSON.stringify([c.turn_id,c.kind,c.quote]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return { claims:valid, latest:turns[0] };
}

export function mergeProgressItems(db:DB,projectId:number,itemId:number,input:{into_item_id:number;revision:number;into_revision:number}):void {
  if(!validId(projectId)||!validId(itemId)||!input||!validId(input.into_item_id)||!validRevision(input.revision)||!validRevision(input.into_revision)) fail('invalid_input');
  tx(db,()=>{ const source=db.prepare('SELECT * FROM progress_items WHERE id=? AND project_id=?').get(itemId,projectId) as Item|undefined; if (!source) return fail('progress_item_not_found'); if (source.merged_into_id !== null) return fail('progress_merge_invalid'); const target=db.prepare('SELECT * FROM progress_items WHERE id=?').get(input.into_item_id) as Item|undefined; if(!target || target.project_id!==projectId || target.merged_into_id!==null || target.id===source.id) return fail('progress_merge_invalid'); check(source,input.revision); check(target,input.into_revision); const now=new Date().toISOString(); const unfinished=source.auto_status!=='done'; event(db,source.id,'merge',prior(source),null,now); event(db,target.id,'merge',prior(target),null,now);
    const from = ownedEvidence(db,source);
    const into = ownedEvidence(db,target);
    const summary = from.latest && (!into.latest || from.latest.started_at > into.latest.started_at) ? source : target;
    db.prepare("UPDATE progress_items SET grouping=CASE WHEN grouping='provisional' THEN 'user' ELSE grouping END,claims_json=?,done_text=?,blocked_text=?,next_text=? WHERE id=?")
      .run(JSON.stringify([...into.claims,...from.claims]),summary.done_text,summary.blocked_text,summary.next_text,target.id);
    db.prepare("UPDATE progress_item_turns SET item_id=?,assigned_by='user' WHERE item_id=?").run(target.id,source.id);
    db.prepare('UPDATE progress_items SET merged_into_id=?,revision=revision+1,updated_at=? WHERE id=?').run(target.id,now,source.id);
    db.prepare('UPDATE progress_items SET changed_after_decision=CASE WHEN user_status IS NOT NULL AND ? THEN 1 ELSE changed_after_decision END,revision=revision+1,updated_at=? WHERE id=?').run(Number(unfinished),now,target.id); recalculateStoredProgress(db,target.id,now);
  });
}
export function splitProgressItem(db:DB,projectId:number,itemId:number,input:{turn_ids:number[];revision:number}):number {
  if(!validId(projectId)||!validId(itemId)||!input||!validRevision(input.revision)||!Array.isArray(input.turn_ids)||!input.turn_ids.length||!input.turn_ids.every(validId)||new Set(input.turn_ids).size!==input.turn_ids.length) return fail('invalid_input');
  return tx(db,()=>{const i=item(db,projectId,itemId);check(i,input.revision);const ids=(db.prepare('SELECT turn_id FROM progress_item_turns WHERE item_id=?').all(itemId) as {turn_id:number}[]).map(x=>x.turn_id);if(input.turn_ids.length>=ids.length||!input.turn_ids.every(id=>ids.includes(id))) return fail('invalid_input');const now=new Date().toISOString();const id=Number(db.prepare("INSERT INTO progress_items(project_id,title,grouping,auto_status,created_at,updated_at) VALUES(?,?,'user','in_progress',?,?)").run(projectId,i.title,now,now).lastInsertRowid);
    const {claims,latest} = ownedEvidence(db,i);
    const moving = new Set(input.turn_ids);
    const update = db.prepare("UPDATE progress_items SET grouping=CASE WHEN grouping='provisional' THEN 'user' ELSE grouping END,claims_json=? WHERE id=?");
    update.run(JSON.stringify(claims.filter(c => moving.has(c.turn_id))),id);
    update.run(JSON.stringify(claims.filter(c => !moving.has(c.turn_id))),itemId);
    if (latest && moving.has(latest.id)) {
      db.prepare('UPDATE progress_items SET done_text=?,blocked_text=?,next_text=? WHERE id=?')
        .run(i.done_text,i.blocked_text,i.next_text,id);
      db.prepare('UPDATE progress_items SET done_text=NULL,blocked_text=NULL,next_text=NULL WHERE id=?').run(itemId);
    }
    for(const turn of input.turn_ids) db.prepare("UPDATE progress_item_turns SET item_id=?,assigned_by='user' WHERE turn_id=?").run(id,turn);event(db,itemId,'split',prior(i),null,now);event(db,id,'split',{},null,now);db.prepare('UPDATE progress_items SET revision=revision+1,updated_at=? WHERE id=?').run(now,itemId);recalculateStoredProgress(db,itemId,now);recalculateStoredProgress(db,id,now);return id;});
}
