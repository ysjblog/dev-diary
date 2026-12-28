import type { DB } from '../db/index.js';
import { compareTestRuns, calculateProgressStatus, readFullPasses, displayedProgressStatus, type ProgressStatus, type StatusTurn } from './progressStatus.js';
import { readItemTaskCounts } from './progressEvidence.js';
import { maskConversationText } from './maskConversationText.mjs';
import { fileLinkedCommits, readProjectCommits } from './progressFileLink.js';
import { lookBackApplies, storedParts, type LookBackRow } from './progressLookBack.js';

type Item = {id:number; title:string; done_text:string|null; blocked_text:string|null; next_text:string|null; grouping:string; openspec_change_id:string|null; claims_json:string; auto_status:string; user_status:string|null; user_status_at:string|null; rejected_at:string|null; reject_reason:string|null; changed_after_decision:number; waiting_since:string|null; revision:number; created_at:string; updated_at:string};
type Turn = StatusTurn & {edited_files_json:string|null;id:number;session_id:number;started_at:string;request_text:string|null;text_state:string;models_json:string;efforts_json:string;test_runs_json:string};
type Session = {id:number;title:string|null;start_time:string;duration:number|null;agent_name:string;token_total:number};
type Commit = {commit_hash:string;subject:string;committed_at:string;turn_id:number;certainty:string};
const array = <T>(s:string):T[] => { try { const v:unknown=JSON.parse(s); return Array.isArray(v)?v as T[]:[]; } catch { return []; } };
const safe = (s:string|null):string|null => { if(s===null) return null; const m=maskConversationText(s); return m.ok?m.value:null; };
const unique = (s:string[]) => [...new Set(s.filter(Boolean))];
/** Only edits by a file tool are certain. An unrecognised shell command is not counted here. */
export function knownEdit(turns:{edit_state:string;edited_files_json:string|null;code_edited_at:string|null;code_edited_known_at?:string|null}[],certainCommitTimes:string[],fileLinked:boolean):'none'|'committed'|'uncommitted'|'unknown' {
  const edited=turns.filter(t=>t.code_edited_known_at||array(t.edited_files_json??'[]').length>0);
  if(!edited.length) return turns.some(t=>t.edit_state==='unknown'||t.edited_files_json===null||(t.edit_state==='possible'&&!t.code_edited_at))||!turns.length?'unknown':'none';
  const last=Math.max(...edited.map(t=>Date.parse(t.code_edited_known_at??t.code_edited_at??'')));
  return fileLinked||certainCommitTimes.some(at=>Date.parse(at)>=last)?'committed':'uncommitted';
}
const latest=(times:(string|null|undefined)[]):string|null=>times.filter((t):t is string=>!!t).sort().at(-1)??null;
/** What a later conversation showed about the leftover, or null when no finished conclusion applies. */
function lookBackView(row:LookBackRow|undefined,item:Item,turns:Turn[],test:{ended_at:string|null;outcome:string}|undefined) {
  if(item.user_status||item.rejected_at||!lookBackApplies(row,item,latest(turns.map(t=>t.ended_at??t.started_at)))||(row.outcome!=='closed'&&row.outcome!=='verify')) return null;
  const parts=storedParts(row), needed=parts.filter(p=>p.kind==='must'||p.kind==='watch');
  const evidence=needed.filter(p=>p.accepted&&p.at).sort((a,b)=>b.at!.localeCompare(a.at!))[0];
  if(!parts.length||(row.outcome==='closed'&&needed.length&&!evidence)) return null;
  // Every gap needs a known time that the settling turn started after. NaN never compares as earlier.
  const gaps=turns.filter(t=>t.code_edited_known_at||t.code_edited_at||array(t.edited_files_json??'[]').length>0).map(t=>Date.parse(latest([t.code_edited_known_at,t.code_edited_at])??''));
  if(test?.outcome==='failed') gaps.push(Date.parse(test.ended_at??''));
  const overrides_gaps=needed.some(p=>p.accepted&&p.state==='settled'&&p.at&&gaps.every(gap=>Date.parse(p.at!)>gap));
  const open=parts.filter(p=>!p.accepted&&(row.outcome==='verify'?p.kind==='watch':p.kind==='optional'||p.kind==='note'));
  return {outcome:row.outcome,basis:needed.length?'evidence' as const:'nothing_required' as const,evidence_at:evidence?.at??null,quote:safe(evidence?.quote??null),remaining:unique(open.map(p=>safe(p.text)??'')),overrides_gaps};
}
const statuses:ProgressStatus[]=['not_started','in_progress','needs_confirmation','done'];
const boardFilter = `i.project_id=? AND i.merged_into_id IS NULL AND (i.openspec_change_id IS NOT NULL OR EXISTS(SELECT 1 FROM progress_item_turns it JOIN progress_turns t ON t.id=it.turn_id WHERE it.item_id=i.id AND t.is_work=1) OR NOT EXISTS(SELECT 1 FROM progress_item_turns it WHERE it.item_id=i.id))`;
export function buildProgressSnapshot(db:DB,projectId:number) {
  const taskCache = new Map<string, {ticked:number;unticked:number}|null>();
  const items=db.prepare(`SELECT i.* FROM progress_items i WHERE ${boardFilter} ORDER BY i.updated_at DESC,i.id DESC`).all(projectId) as Item[];
  const fullPasses=readFullPasses(db,projectId);
  const projectCommits=readProjectCommits(db,projectId);
  const lookBacks=new Map((db.prepare('SELECT b.* FROM progress_look_backs b JOIN progress_items i ON i.id=b.item_id WHERE i.project_id=?').all(projectId) as LookBackRow[]).map(row=>[row.item_id,row]));
  const columns:Record<ProgressStatus,ReturnType<typeof card>[]>={not_started:[],in_progress:[],needs_confirmation:[],done:[]};
  function card(i:Item) {
    const turns=db.prepare('SELECT t.* FROM progress_turns t JOIN progress_item_turns it ON it.turn_id=t.id WHERE it.item_id=? AND t.is_work=1 ORDER BY t.started_at,t.id').all(i.id) as Turn[];
    const latestFinished=turns.filter(t=>t.finished&&t.ended_at).map(t=>t.ended_at!).sort().at(-1)??null;
    const status=displayedProgressStatus({...i,latest_finished_at:latestFinished}) as ProgressStatus;
    const commits=db.prepare('SELECT c.commit_hash,c.subject,c.committed_at,c.turn_id,c.certainty FROM progress_commits c JOIN progress_item_turns it ON it.turn_id=c.turn_id WHERE it.item_id=? AND c.project_id=? ORDER BY c.committed_at DESC').all(i.id,projectId) as Commit[];
    const sessionRows=db.prepare('SELECT DISTINCT s.id,s.title,s.start_time,s.duration,s.agent_name,s.token_total FROM sessions s JOIN progress_turns t ON t.session_id=s.id JOIN progress_item_turns it ON it.turn_id=t.id WHERE it.item_id=? AND t.is_work=1 ORDER BY s.start_time').all(i.id) as Session[];
    const sessions=sessionRows.map(s=>{const ts=turns.filter(t=>t.session_id===s.id);const models=unique(ts.flatMap(t=>array<string>(t.models_json).filter(x=>typeof x==='string')));const efforts=unique(ts.flatMap(t=>array<string>(t.efforts_json).filter(x=>typeof x==='string')));const branches=unique(ts.map(t=>t.branch??''));return {id:s.id,title:safe(s.title),date:s.start_time,duration:s.duration,tool:s.agent_name||'unknown',models:models.length?models:['unknown'],effort:efforts.length?efforts:['unknown'],token_total:s.token_total,token_scope:'whole_session' as const,branch:branches.length===1?branches[0]!:null,turns:ts.map(t=>({id:t.id,request:safe(t.request_text),reply:safe(t.reply_text),text_state:t.text_state}))};});
    const taskEvidence=readItemTaskCounts(db,projectId,i.id,taskCache);
    const treeCleanAt=(db.prepare('SELECT progress_tree_clean_at AS t FROM projects WHERE id=?').get(projectId) as {t:string|null}|undefined)?.t??null;
    const fileCommits=fileLinkedCommits(turns,projectCommits)??[];
    const facts=calculateProgressStatus({file_linked:fileCommits.length>0,tree_clean_at:treeCleanAt,full_passes:fullPasses,turns:turns.map(t=>({...t,test_runs:array(t.test_runs_json)})),commits,grouping:taskEvidence.hasChanges&&!turns.length?'user':i.grouping,claims:array(i.claims_json),tasks:taskEvidence.counts});
    // Commits linked through files sit beside the direct ones, once each, marked by how they were linked.
    const listed=[...commits.map(c=>({...c,linked_by:'direct' as const})),...(facts.file_linked?fileCommits.filter(f=>!commits.some(c=>c.commit_hash===f.commit_hash)).map(({commit_hash,subject,committed_at,turn_id,certainty})=>({commit_hash,subject,committed_at,turn_id:turn_id!,certainty,linked_by:'files' as const})):[])].sort((a,b)=>b.committed_at.localeCompare(a.committed_at));
    const tests=turns.flatMap(t=>array<{ended_at:string|null;outcome:string;command_hash:string|null;passed_count?:number|null}>(t.test_runs_json)).sort(compareTestRuns);
    const lastEvent=db.prepare("SELECT action FROM progress_item_events WHERE item_id=? AND created_at=? AND action IN ('confirm','reject','move') ORDER BY id DESC LIMIT 1").get(i.id,i.user_status_at) as {action:string}|undefined;
    const completion_reported = status === 'needs_confirmation' && !i.user_status && !i.rejected_at &&
      !i.blocked_text?.trim() && !taskEvidence.unreadable && facts.reported;
    return {id:i.id,look_back:lookBackView(lookBacks.get(i.id),i,turns,tests.at(-1)),completion_reported,known_edit:knownEdit(turns,commits.filter(c=>c.certainty==='certain').map(c=>c.committed_at),fileCommits.length>0),title:safe(i.title),done_text:safe(i.done_text),blocked_text:safe(i.blocked_text),next_text:safe(i.next_text),status,auto_status:i.auto_status,start_date:turns[0]?.started_at??null,last_activity_date:turns.at(-1)?.ended_at??turns.at(-1)?.started_at??null,tools:unique(sessions.map(s=>s.tool)),models:unique(sessions.flatMap(s=>s.models)),session_count:sessions.length,sessions,no_session:sessions.length===0,commits:listed.map(c=>({...c,subject:safe(c.subject)})),latest_test_result:tests.at(-1)??null,evidence_present:{certain_commit:commits.some(c=>c.certainty==='certain')||facts.file_linked,test_result:tests.length>0},missing_evidence:taskEvidence.unreadable?[...facts.missing,'openspec_tasks_unknown']:facts.missing,decided_by:i.user_status && !(i.rejected_at && latestFinished && latestFinished>i.rejected_at && (!i.user_status_at || i.user_status_at<=i.rejected_at))?'user':'evidence',decision_at:i.user_status_at,reject_reason:safe(i.reject_reason),waiting_since:status==='needs_confirmation'?i.waiting_since:null,changed_after_decision:Boolean(i.changed_after_decision),changed_after_decision_kind:i.changed_after_decision?(lastEvent?.action==='move'&&i.user_status!=='done'?'move':'confirmation'):null,revision:i.revision,openspec_change_id:i.openspec_change_id};
  }
  for(const i of items){const c=card(i);if(statuses.includes(c.status)) columns[c.status].push(c);}
  const waiting=(db.prepare(`SELECT COUNT(*) AS n FROM progress_turns t JOIN progress_item_turns it ON it.turn_id=t.id JOIN progress_items i ON i.id=it.item_id WHERE i.project_id=? AND i.merged_into_id IS NULL AND i.grouping='provisional' AND i.user_status IS NULL AND t.is_work=1 AND NOT EXISTS(SELECT 1 FROM progress_item_events e WHERE e.item_id=i.id)`).get(projectId) as {n:number}).n;
  const notWork=(db.prepare('SELECT COUNT(DISTINCT t.session_id) AS n FROM progress_turns t JOIN sessions s ON s.id=t.session_id WHERE s.project_id=? AND t.is_work=0').get(projectId) as {n:number}).n;
  const sources=db.prepare("SELECT p.state,p.reason,p.read_at,p.session_id FROM progress_sources p JOIN sessions s ON s.id=p.session_id WHERE s.project_id=? AND p.state IN ('unreadable','partial') ORDER BY p.read_at DESC").all(projectId) as {state:string;reason:string|null;read_at:string;session_id:number}[];
  return {columns,waiting_to_organise_count:waiting,not_work_count:notWork,unreadable_sources:sources,warnings:unique(sources.map(s=>s.reason??'source_unreadable'))};
}
export function countPendingConfirmation(db:DB,projectId:number):number {
  const items=db.prepare(`SELECT i.auto_status,i.user_status,i.user_status_at,i.rejected_at,(SELECT MAX(t.ended_at) FROM progress_item_turns it JOIN progress_turns t ON t.id=it.turn_id WHERE it.item_id=i.id AND t.is_work=1 AND t.finished=1) AS latest_finished_at FROM progress_items i WHERE ${boardFilter}`).all(projectId) as {auto_status:string;user_status:string|null;user_status_at:string|null;rejected_at:string|null;latest_finished_at:string|null}[];
  return items.filter(item=>displayedProgressStatus(item)==='needs_confirmation').length;
}
