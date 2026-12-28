import { randomUUID } from 'node:crypto';
import type { DB } from '../db/index.js';
import type { AppSettings } from './settings.js';
import { listActiveChanges, refreshProgressEvidence } from './progressEvidence.js';
import { selectGroupingTurns, buildGroupingPrompt, checkGroupingOutput } from './progressGroupingPrompt.js';
import { describeProgressProvider, consentFingerprint, runProgressPrompt } from './progressProviders.js';
import { claimProgressLease, assertProgressLease, renewProgressLease, releaseProgressLease } from './progressLease.js';
import { DiaryAgentAuthError, DiaryAgentQuotaError } from './diaryAgent.js';

type Options = { loadSettings: () => AppSettings; env?: NodeJS.ProcessEnv; signal?: AbortSignal; assertLease?: () => void; runProgressPrompt?: typeof runProgressPrompt; now?: () => Date; leaseMs?: number };

export function ensureOpenSpecItems(db: DB, projectId: number, activeChanges: string[]): void {
  const run = db.transaction(() => {
    for (const change of new Set(activeChanges)) {
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(change) || change === 'archive') continue;
      const existing = db.prepare('SELECT id,merged_into_id FROM progress_items WHERE project_id=? AND openspec_change_id=? ORDER BY id').all(projectId, change) as { id: number; merged_into_id: number | null }[];
      const covering = db.prepare(`SELECT i.id FROM progress_items i JOIN progress_item_turns it ON it.item_id=i.id JOIN progress_turns t ON t.id=it.turn_id
        WHERE i.project_id=? AND i.merged_into_id IS NULL AND json_valid(t.change_ids_json) AND EXISTS (SELECT 1 FROM json_each(t.change_ids_json) WHERE value=?) ORDER BY i.id LIMIT 1`).get(projectId, change) as { id: number } | undefined;
      const separate = existing.find(i => i.merged_into_id === null);
      if (covering && separate && covering.id !== separate.id) {
        db.prepare(`UPDATE progress_items SET merged_into_id=?,revision=revision+1,updated_at=? WHERE id=? AND user_status IS NULL AND NOT EXISTS (SELECT 1 FROM progress_item_events WHERE item_id=?) AND NOT EXISTS (SELECT 1 FROM progress_item_turns WHERE item_id=progress_items.id)`).run(covering.id, new Date().toISOString(), separate.id, separate.id);
      } else if (existing.length === 0) {
        const at = new Date().toISOString();
        db.prepare("INSERT INTO progress_items(project_id,title,openspec_change_id,grouping,auto_status,created_at,updated_at) VALUES(?,?,?,'provisional','not_started',?,?)").run(projectId, change, change, at, at);
        if (covering) db.prepare('UPDATE progress_items SET merged_into_id=? WHERE id=last_insert_rowid()').run(covering.id);
      }
    }
  });
  if (db.inTransaction) run(); else run.immediate();
}

// UNION visits each same-project ancestor once, even for malformed cycles.
function changeOwner(db: DB, project: number, change: string, revisions: Map<number, number>) {
  const chain = db.prepare(`WITH RECURSIVE owners(id) AS (
    SELECT id FROM progress_items WHERE project_id=? AND openspec_change_id=?
    UNION SELECT i.merged_into_id FROM progress_items i JOIN owners o ON i.id=o.id
    WHERE i.project_id=? AND i.merged_into_id IS NOT NULL
  ) SELECT i.id,i.revision,i.grouping,i.merged_into_id,i.openspec_change_id,
    (i.user_status IS NOT NULL OR EXISTS(SELECT 1 FROM progress_item_events WHERE item_id=i.id)) AS acted,
    EXISTS(SELECT 1 FROM progress_item_turns WHERE item_id=i.id) AS occupied
    FROM progress_items i JOIN owners o ON o.id=i.id WHERE i.project_id=?`)
    .all(project,change,project,project) as {id:number;revision:number;grouping:string;merged_into_id:number|null;openspec_change_id:string|null;acted:number;occupied:number}[];
  if (!chain.length) return null;
  const roots = chain.filter(row => row.merged_into_id === null);
  // A protected empty placeholder stays separate; the provider may still create
  // an independent card without assigning anything to that placeholder.
  if (chain.length === 1 && roots[0]?.acted && !roots[0].occupied) return null;
  if (roots.length !== 1 || chain.some(row => row.acted || revisions.get(row.id) !== row.revision))
    throw new Error('change_conflict');
  const root = roots[0]!;
  if (root.occupied && root.grouping === 'provider') return root.id;
  // An empty spec may point to the very provisional turns now being grouped.
  if (root.occupied && root.openspec_change_id === change) throw new Error('occupied_change');
  return null;
}

const CONFLICT_DETAILS = ['item_changed', 'change_target_conflict', 'protected_change', 'occupied_change', 'change_conflict', 'consent_changed', 'invalid_claims'];
// Only fixed internal codes leave this function, never an error message.
function conflictDetail(error: unknown): string {
  return error instanceof Error && CONFLICT_DETAILS.includes(error.message) ? error.message : 'other';
}

export async function refreshProjectProgress(db: DB, projectId: number, deps: Options) {
  const result = { attempted: 0, provider_success: 0, failed: 0, skipped_no_consent: 0, skipped_no_turns: 0, turns_remaining: 0, reason: null as string | null, reason_detail: null as string | null, stop_provider: null as 'quota' | 'auth' | null };
  const now = deps.now ?? (() => new Date()); const owner = randomUUID();
  deps.assertLease?.();
  const lease = claimProgressLease(db, projectId, owner, deps.leaseMs ?? 300000, now());
  const remaining = () => selectGroupingTurns(db, projectId).turns.length;
  if (!lease) { result.reason = 'progress_refresh_running'; result.turns_remaining = remaining(); return result; }
  const assertLease = () => { deps.assertLease?.(); if (deps.signal?.aborted) throw deps.signal.reason ?? new Error('aborted'); assertProgressLease(db, projectId, owner, lease.generation, now()); };
  const consent = () => {
    try {
      const row = db.prepare("SELECT value FROM app_settings WHERE key='progress_ai'").get() as { value: string } | undefined;
      const value = row && JSON.parse(row.value); const provider = describeProgressProvider(deps.loadSettings(), deps.env ?? process.env);
      return value?.enabled === true && !!value.consented_at && !!provider && provider.kind !== 'unsupported' && value.consent_fingerprint === consentFingerprint(provider);
    } catch { return false; }
  };
  try {
    const project = db.prepare('SELECT root_path FROM projects WHERE id=?').get(projectId) as { root_path: string } | undefined;
    if (!project) { result.reason = 'project_not_found'; return result; }
    const active = listActiveChanges(project.root_path);
    let leaseLost = false;
    try {
      db.transaction(() => {
        try { assertLease(); } catch { leaseLost = true; throw new Error('lease_lost'); }
        ensureOpenSpecItems(db, projectId, active.changes);
      }).immediate();
    } catch (error) {
      if (leaseLost) { result.reason = 'lease_lost'; return result; }
      throw error;
    }
    const warnings = await refreshProgressEvidence(db, projectId, now(), assertLease);
    if (warnings.includes('lease_lost')) { result.reason = 'lease_lost'; return result; }
    if (active.warning || warnings.length) result.reason = active.warning ?? warnings[0] ?? null;
    for (let batch = 0; batch < 3; batch++) {
    const input = selectGroupingTurns(db, projectId, active.changes);
    if (!input.turns.length) { if (batch === 0) result.skipped_no_turns = 1; return result; }
    if (!consent()) { result.skipped_no_consent = 1; result.reason = 'consent_off'; return result; }
    const settings = deps.loadSettings(); const provider = describeProgressProvider(settings, deps.env ?? process.env);
    const ollama = provider?.kind === 'ollama' ? settings.custom_agents.find(a => a.id === provider.agent_id)?.ollama : undefined;
    const prompt = buildGroupingPrompt(input, ollama ? { num_ctx: ollama.num_ctx ?? 4096, num_predict: ollama.num_predict ?? 1024 } : {});
    if (prompt.reason) { result.reason = prompt.reason; return result; }
    const revisions = new Map((db.prepare('SELECT id,revision FROM progress_items WHERE project_id=?').all(projectId) as { id: number; revision: number }[]).map(i => [i.id, i.revision]));
    let answer: Awaited<ReturnType<typeof runProgressPrompt>>;
    assertLease();
    try { answer = await (deps.runProgressPrompt ?? runProgressPrompt)(db, { prompt: prompt.prompt, loadSettings: deps.loadSettings, env: deps.env, signal: deps.signal, assertLease }); }
    catch (error) { deps.assertLease?.(); if (deps.signal?.aborted) throw deps.signal.reason; result.failed++; result.stop_provider = error instanceof DiaryAgentQuotaError ? 'quota' : error instanceof DiaryAgentAuthError ? 'auth' : null; result.reason = result.stop_provider ? `provider_${result.stop_provider}` : 'provider_failed'; return result; }
    if (answer.status === 'skipped') { const reasons = ['consent_off','consent_changed','no_provider','provider_not_contained','context_too_small','prompt_too_long','masking_failed','tool_call']; result.reason = reasons.includes(answer.reason) || answer.reason.startsWith('isolation_') ? answer.reason : 'provider_skipped'; if (['consent_off','consent_changed','no_provider','provider_not_contained'].includes(answer.reason)) result.skipped_no_consent = 1; return result; }
    const checked = checkGroupingOutput(answer.text, prompt.included);
    if (!checked.output) { result.failed++; result.reason = 'invalid_batch'; result.reason_detail = checked.detail; return result; }
    const output = checked.output;
    try {
      db.transaction(() => {
        assertLease(); if (!consent()) throw new Error('consent_changed');
        const check = db.prepare(`SELECT i.id,i.revision FROM progress_item_turns it JOIN progress_items i ON i.id=it.item_id JOIN progress_turns t ON t.id=it.turn_id WHERE it.turn_id=? AND it.item_id=? AND it.assigned_by='provisional' AND i.grouping='provisional' AND i.user_status IS NULL AND i.merged_into_id IS NULL AND t.is_work=1 AND NOT EXISTS (SELECT 1 FROM progress_item_events e WHERE e.item_id=i.id)`);
        for (const t of prompt.included.turns) { const row = check.get(t.id,t.item_id) as { revision: number } | undefined; if (!row || row.revision !== revisions.get(t.item_id)) throw new Error('item_changed'); }
        const targets = new Set<number>(); const first = new Map<number,number>(); const at = now().toISOString();
        for (const item of output.items) {
          let target = item.item_id;
          if (item.openspec_change_id) {
            const owner = changeOwner(db,projectId,item.openspec_change_id,revisions);
            if (owner !== null) {
              if ((target !== null && target !== owner) || !prompt.included.items.some(i => i.id === owner))
                throw new Error('change_target_conflict');
              target = owner;
            }
          }
          let acted = false;
          if (target !== null) {
            const row = db.prepare("SELECT revision, (user_status IS NOT NULL OR EXISTS(SELECT 1 FROM progress_item_events e WHERE e.item_id=i.id)) AS acted FROM progress_items i WHERE id=? AND project_id=? AND merged_into_id IS NULL").get(target,projectId) as { revision: number; acted: number } | undefined;
            if (!row || row.revision !== revisions.get(target) || targets.has(target)) throw new Error('item_changed');
            acted = !!row.acted;
            if (acted && item.openspec_change_id) throw new Error('protected_change');
          } else {
            target = Number(db.prepare("INSERT INTO progress_items(project_id,title,grouping,auto_status,created_at,updated_at) VALUES(?,?,'provider','in_progress',?,?)").run(projectId,item.title,at,at).lastInsertRowid);
          }
          targets.add(target);
          if (item.openspec_change_id) {
            const changeItem = db.prepare('SELECT id, (user_status IS NOT NULL OR EXISTS(SELECT 1 FROM progress_item_events e WHERE e.item_id=i.id)) AS acted FROM progress_items i WHERE project_id=? AND openspec_change_id=? AND merged_into_id IS NULL').get(projectId,item.openspec_change_id) as {id:number; acted:number} | undefined;
            if (changeItem && changeItem.id !== target) {
              const revision = db.prepare('SELECT revision FROM progress_items WHERE id=?').get(changeItem.id) as { revision: number };
              if (revision.revision !== revisions.get(changeItem.id)) throw new Error('item_changed');
              if (!changeItem.acted) {
                const changed = db.prepare('UPDATE progress_items SET merged_into_id=?,revision=revision+1,updated_at=? WHERE id=? AND user_status IS NULL AND NOT EXISTS(SELECT 1 FROM progress_item_events WHERE item_id=?)').run(target,at,changeItem.id,changeItem.id);
                if (!changed.changes) throw new Error('item_changed');
              }
            } else if (!changeItem) {
              const historical = db.prepare('SELECT 1 FROM progress_items WHERE project_id=? AND openspec_change_id=?').get(projectId,item.openspec_change_id);
              if (!historical) db.prepare('UPDATE progress_items SET openspec_change_id=? WHERE id=? AND openspec_change_id IS NULL').run(item.openspec_change_id,target);
            }
          }
          const current = db.prepare('SELECT claims_json FROM progress_items WHERE id=?').get(target) as { claims_json: string };
          const oldClaims: unknown = JSON.parse(current.claims_json);
          if (!Array.isArray(oldClaims)) throw new Error('invalid_claims');
          const seen = new Set<string>();
          const claims = [...oldClaims, ...item.claims].filter(claim => {
            const key = JSON.stringify([claim?.turn_id, claim?.kind, claim?.quote]);
            if (seen.has(key)) return false;
            seen.add(key); return true;
          });
          const latest = db.prepare('SELECT MAX(t.started_at) AS started_at FROM progress_item_turns it JOIN progress_turns t ON t.id=it.turn_id WHERE it.item_id=? AND t.is_work=1').get(target) as { started_at: string | null };
          const turnTime = db.prepare('SELECT started_at FROM progress_turns WHERE id=?');
          const recent = latest.started_at === null || item.turn_ids.some(id => (turnTime.get(id) as { started_at: string }).started_at >= latest.started_at!);
          db.prepare("UPDATE progress_items SET title=CASE WHEN ? AND NOT ? THEN ? ELSE title END,done_text=CASE WHEN ? THEN ? ELSE done_text END,blocked_text=CASE WHEN ? THEN ? ELSE blocked_text END,next_text=CASE WHEN ? THEN ? ELSE next_text END,claims_json=?,grouping=CASE WHEN ? THEN grouping ELSE 'provider' END,revision=revision+1,updated_at=? WHERE id=?").run(Number(recent),Number(acted),item.title,Number(recent),item.done,Number(recent),item.blocked,Number(recent),item.next,JSON.stringify(claims),Number(acted),at,target);
          for (const id of item.turn_ids) { const source = prompt.included.turns.find(t => t.id === id)!; if (!first.has(source.item_id)) first.set(source.item_id,target); db.prepare("UPDATE progress_item_turns SET item_id=?,assigned_by='provider' WHERE turn_id=?").run(target,id); }
        }
        for (const id of output.not_work) db.prepare('UPDATE progress_turns SET is_work=0 WHERE id=?').run(id);
        for (const [source,target] of first) if (source !== target) db.prepare('UPDATE progress_items SET merged_into_id=?,revision=revision+1,updated_at=? WHERE id=? AND NOT EXISTS(SELECT 1 FROM progress_item_turns it JOIN progress_turns t ON t.id=it.turn_id WHERE it.item_id=? AND t.is_work=1)').run(target,at,source,source);
        assertLease(); if (!consent()) throw new Error('consent_changed');
      }).immediate();
    } catch (error) { deps.assertLease?.(); if (deps.signal?.aborted) throw deps.signal.reason; result.failed++; result.reason = 'batch_conflict'; result.reason_detail = conflictDetail(error); return result; }
    result.provider_success++;
    const after = await refreshProgressEvidence(db, projectId, now(), assertLease);
    if (after.includes('lease_lost')) { result.reason = 'lease_lost'; return result; }
    if (after.length) result.reason = after[0] ?? null;
    if (batch === 2 || output.items.length === 0 && output.not_work.length === 0 || remaining() === 0) return result;
    if (!renewProgressLease(db, projectId, owner, lease.generation, deps.leaseMs ?? 300000, now())) { result.reason = 'lease_lost'; return result; }
    }
    return result;
  } catch { deps.assertLease?.(); if (deps.signal?.aborted) throw deps.signal.reason; result.reason = 'refresh_failed'; return result; }
  finally { result.attempted = result.provider_success + result.failed; result.turns_remaining = remaining(); releaseProgressLease(db, projectId, owner, lease.generation); }
}
