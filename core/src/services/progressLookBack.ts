import { createHash, randomUUID } from 'node:crypto';
import type { DB } from '../db/index.js';
import type { AppSettings } from './settings.js';
import { consentFingerprint, describeProgressProvider, runProgressPrompt } from './progressProviders.js';
import { DiaryAgentAuthError, DiaryAgentEmptyOutputError, DiaryAgentQuotaError, DiaryAgentTimeoutError } from './diaryAgent.js';
import { maskConversationText } from './maskConversationText.mjs';
import { taipeiDate } from './taipeiDate.js';
import {
  buildCheckPrompt, buildFindPrompt, buildJudgePrompt, buildOwnTextPrompt, conclude, readAnswer, readJudgement, wordsOf,
  type Basis, type LookBackCard, type LookBackTurn, type Part,
} from './progressLookBackPrompt.js';

export const LOOK_BACK_LIMITS = { cards: 20, calls: 12, ms: 5 * 60_000, judgeUntilMs: 3.5 * 60_000, find: 10, judge: 5, check: 8, stoppedDays: 7 };
export type LookBackRow = { item_id: number; item_revision: number; text_hash: string; checked_through: number; outcome: 'closed' | 'verify' | 'open' | 'insufficient'; parts_json: string; checked_at: string };
type ItemText = { title: string; done_text: string | null; blocked_text: string | null; next_text: string | null };
type Options = {
  loadSettings: () => AppSettings; date: string; env?: NodeJS.ProcessEnv; signal?: AbortSignal; now?: () => Date;
  runProgressPrompt?: typeof runProgressPrompt; limitMs?: number; sleep?: (ms: number) => Promise<void>;
};
type Counts = Record<'selected' | 'calls' | 'closed' | 'verify' | 'open' | 'insufficient' | 'objected' | 'failed' | 'unanswered' | 'discarded', number>;
export type LookBackResult = { started: boolean; reason: string | null; counts: Counts };

export const lookBackTextHash = (item: ItemText): string =>
  createHash('sha256').update(JSON.stringify([item.title, item.done_text, item.blocked_text, item.next_text])).digest('hex');

/** A stored conclusion counts only for the card text, revision and turns it was made with. */
export function lookBackApplies(row: LookBackRow | undefined, item: ItemText & { revision: number }, lastActivity: string | null): row is LookBackRow {
  return !!row && row.item_revision === item.revision && row.text_hash === lookBackTextHash(item) && (!lastActivity || lastActivity <= row.checked_at);
}

const dayNumber = (date: string) => Date.parse(`${date}T00:00:00Z`) / 86_400_000;
export const storedParts = (row: LookBackRow | undefined): Part[] => { try { const v: unknown = JSON.parse(row?.parts_json ?? '[]'); return Array.isArray(v) ? v as Part[] : []; } catch { return []; } };
const at = (turn: LookBackTurn) => Date.parse(turn.started_at);
// `checked_through` is the start time of the last turn offered: turn ids do not follow time.
const TRACKED = "p.ignored=0 AND p.scan_paused=0 AND p.tracking_status<>'paused' AND p.presence_status='present' AND p.linked_worktree=0";

function loadTurns(db: DB): LookBackTurn[] {
  const rows = db.prepare(`SELECT t.id,t.started_at,t.request_text,t.reply_text,t.edited_files_json,s.project_id,p.name AS project FROM progress_turns t
    JOIN sessions s ON s.id=t.session_id JOIN projects p ON p.id=s.project_id WHERE t.is_work=1 AND t.text_state='ok' AND ${TRACKED} ORDER BY t.started_at,t.id`)
    .all() as (Omit<LookBackTurn, 'request' | 'reply'> & { request_text: string | null; reply_text: string | null })[];
  return rows.map(({ request_text, reply_text, ...row }) => ({ ...row, request: request_text ?? '', reply: reply_text ?? '' }));
}

/** Stopped cards that have a later, unchecked turn: never-checked first, then the newest activity. */
export function selectLookBackCards(db: DB, now: Date, turns = loadTurns(db)): LookBackCard[] {
  const items = db.prepare(`SELECT i.*,p.name AS project,p.root_path,
      (SELECT MAX(COALESCE(t.ended_at,t.started_at)) FROM progress_item_turns it JOIN progress_turns t ON t.id=it.turn_id WHERE it.item_id=i.id AND t.is_work=1) AS last
    FROM progress_items i JOIN projects p ON p.id=i.project_id
    WHERE i.grouping='provider' AND i.merged_into_id IS NULL AND i.user_status IS NULL AND i.rejected_at IS NULL AND i.auto_status<>'done'
      AND (TRIM(COALESCE(i.blocked_text,''))<>'' OR TRIM(COALESCE(i.next_text,''))<>'') AND ${TRACKED}`)
    .all() as (ItemText & { id: number; project_id: number; revision: number; project: string; root_path: string; last: string | null })[];
  const checks = new Map((db.prepare('SELECT * FROM progress_look_backs').all() as LookBackRow[]).map(row => [row.item_id, row]));
  const today = dayNumber(taipeiDate(now));
  const offered = new Map<number, LookBackTurn[]>();
  const turnsFor = (item: { project_id: number; project: string; root_path: string }) => {
    let list = offered.get(item.project_id);
    if (!list) {
      const names = [...new Set([item.project, item.root_path.split('/').at(-1) ?? ''])].filter(name => name.length > 3);
      list = turns.filter(t => t.project_id === item.project_id || names.some(name => t.request.includes(name) || t.reply.includes(name)));
      offered.set(item.project_id, list);
    }
    return list;
  };
  const cards: (LookBackCard & { checked: boolean })[] = [];
  for (const item of items) {
    if (!item.last || today - dayNumber(taipeiDate(new Date(item.last))) <= LOOK_BACK_LIMITS.stoppedDays) continue;
    const row = checks.get(item.id);
    const applies = lookBackApplies(row, item, item.last);
    if (applies && row.outcome === 'closed') continue;
    const last = Date.parse(item.last), cursor = applies ? Math.max(last, row.checked_through) : last;
    const later = turnsFor(item).filter(t => at(t) > last);
    if (!later.some(t => at(t) > cursor)) continue;
    cards.push({
      id: item.id, project_id: item.project_id, revision: item.revision, hash: lookBackTextHash(item), last: item.last, cursor, later, checked: applies,
      title: item.title, done: item.done_text ?? '', blocked: item.blocked_text ?? '', next: item.next_text ?? '',
      accepted: applies ? storedParts(row).filter(part => part.accepted) : [], picks: [],
    });
  }
  return cards.sort((a, b) => Number(a.checked) - Number(b.checked) || b.last.localeCompare(a.last)).slice(0, LOOK_BACK_LIMITS.cards);
}

/** Turns whose words are closest to what the card left open; rare words weigh more. */
function overlapTurns(card: LookBackCard, words: Map<number, Set<string>>, files: Set<string>): number[] {
  const left = wordsOf(`${card.blocked} ${card.next}`), key = new Set([...left, ...wordsOf(card.title)]);
  const own = card.later.filter(t => t.project_id === card.project_id), cross = card.later.filter(t => t.project_id !== card.project_id);
  const rank = (list: LookBackTurn[]) => {
    const weight = new Map([...key].map(w => [w, Math.log(1 + list.length / Math.max(1, list.filter(t => words.get(t.id)!.has(w)).length))]));
    return list.map(turn => {
      let whole = 0; for (const w of key) if (words.get(turn.id)!.has(w)) whole += weight.get(w)! * (left.has(w) ? 1 : 0.6);
      const best = turn.reply.split(/\n+/).filter(line => line.trim().length > 3).map(line => {
        const has = wordsOf(line); let sum = 0; for (const w of key) if (has.has(w)) sum += weight.get(w)!;
        return sum * (/成功|完成|通過|已|不做|封存|取消|passed|done/.test(line) ? 1.3 : 1);
      }).sort((a, b) => b - a).slice(0, 3).reduce((a, b) => a + b, 0);
      return { id: turn.id, score: whole * 0.5 + best + (fileHashes(turn.edited_files_json).some(h => files.has(h)) ? 8 : 0) };
    }).sort((a, b) => b.score - a.score).map(entry => entry.id);
  };
  return [...rank(own).slice(0, 6), ...rank(cross).slice(0, 2)].slice(0, 6);
}
const fileHashes = (json: string | null | undefined): string[] => json?.match(/[0-9a-f]{64}/g) ?? [];

class Stop extends Error { constructor(readonly reason: string) { super(reason); } }
const busy = (error: unknown) => /^SQLITE_(BUSY|LOCKED)/.test(String((error as { code?: unknown } | null)?.code ?? ''));
const failureReason = (error: unknown) => error instanceof DiaryAgentQuotaError ? 'provider_quota' : error instanceof DiaryAgentAuthError ? 'provider_auth'
  : error instanceof DiaryAgentTimeoutError ? 'provider_timeout' : error instanceof DiaryAgentEmptyOutputError ? 'provider_empty' : 'provider_failed';
const SKIP_REASONS = ['consent_off', 'consent_changed', 'no_provider', 'provider_not_contained', 'context_too_small', 'prompt_too_long', 'masking_failed', 'tool_call'];

/** The worst number of check calls when `more` cards could join either of the two waiting lists. */
export function checksNeeded(evidence: number, own: number, more: number): number {
  let worst = 0;
  for (let x = 0; x <= more; x++) worst = Math.max(worst, Math.ceil((evidence + x) / LOOK_BACK_LIMITS.check) + Math.ceil((own + more - x) / LOOK_BACK_LIMITS.check));
  return worst;
}

export async function runProgressLookBack(db: DB, options: Options): Promise<LookBackResult> {
  const now = options.now ?? (() => new Date()), sleep = options.sleep ?? (ms => new Promise<void>(resolve => { setTimeout(resolve, ms); }));
  const counts: Counts = { selected: 0, calls: 0, closed: 0, verify: 0, open: 0, insufficient: 0, objected: 0, failed: 0, unanswered: 0, discarded: 0 };
  const owner = randomUUID(), began = Date.now();
  const timeout = AbortSignal.timeout(options.limitMs ?? LOOK_BACK_LIMITS.ms);
  const signal = AbortSignal.any([timeout, ...(options.signal ? [options.signal] : [])]);
  const write = async <T>(work: () => T): Promise<T> => {
    for (let attempt = 0; ; attempt++) {
      try { return db.transaction(work).immediate(); }
      catch (error) { if (!busy(error) || attempt >= 3) throw error; await sleep(500 * (attempt + 1)); }
    }
  };
  const storedConsent = (): string | null => {
    try {
      const row = db.prepare("SELECT value FROM app_settings WHERE key='progress_ai'").get() as { value: string } | undefined;
      const value = row && JSON.parse(row.value) as Record<string, unknown>;
      return value && value.enabled === true && value.consented_at && value.consent_fingerprint ? JSON.stringify([value.consented_at, value.consent_fingerprint]) : null;
    } catch { return null; }
  };
  const providerConsent = (): string | null => {
    const provider = describeProgressProvider(options.loadSettings(), options.env ?? process.env), stored = storedConsent();
    return provider && provider.kind !== 'unsupported' && stored && JSON.parse(stored)[1] === consentFingerprint(provider) ? stored : null;
  };
  const consent = providerConsent();
  if (!consent) return { started: false, reason: 'consent_off', counts };

  const turns = loadTurns(db);
  const cards = selectLookBackCards(db, now(), turns);
  if (!cards.length) return { started: false, reason: 'nothing_to_check', counts };
  const claimed = await write(() => db.prepare('INSERT OR IGNORE INTO progress_look_back_runs(date,owner,started_at) VALUES(?,?,?)').run(options.date, owner, now().toISOString()).changes);
  if (!claimed) return { started: false, reason: 'date_claimed', counts };
  counts.selected = cards.length;

  const assertRunning = () => {
    if (signal.aborted) throw new Stop(timeout.aborted ? 'time_limit' : 'shutdown');
    if (providerConsent() !== consent) throw new Stop('consent_changed');
  };
  const ask = async (prompt: string): Promise<string> => {
    assertRunning();
    if (counts.calls >= LOOK_BACK_LIMITS.calls) throw new Stop('call_limit');
    counts.calls++;
    let answer: Awaited<ReturnType<typeof runProgressPrompt>>;
    try { answer = await (options.runProgressPrompt ?? runProgressPrompt)(db, { prompt, loadSettings: options.loadSettings, env: options.env, signal, claudeModel: 'sonnet' }); }
    catch (error) { assertRunning(); throw new Stop(failureReason(error)); }
    if (answer.status === 'skipped') throw new Stop(SKIP_REASONS.includes(answer.reason) || answer.reason.startsWith('isolation_') ? answer.reason : 'provider_skipped');
    assertRunning();
    return answer.text;
  };
  const store = async (card: LookBackCard, outcome: LookBackRow['outcome'], parts: Part[]) => {
    assertRunning();
    const kept = parts.map(part => ({ ...part, text: masked(part.text), quote: masked(part.quote) }));
    const result = await write((): 'stored' | 'discarded' | 'consent_changed' | 'date_lost' => {
      if (storedConsent() !== consent) return 'consent_changed';
      if (!db.prepare('SELECT 1 FROM progress_look_back_runs WHERE date=? AND owner=? AND ended_at IS NULL').get(options.date, owner)) return 'date_lost';
      const item = db.prepare('SELECT * FROM progress_items WHERE id=? AND merged_into_id IS NULL AND user_status IS NULL').get(card.id) as (ItemText & { revision: number }) | undefined;
      if (!item || item.revision !== card.revision || lookBackTextHash(item) !== card.hash) return 'discarded';
      db.prepare(`INSERT INTO progress_look_backs(item_id,item_revision,text_hash,checked_through,outcome,parts_json,checked_at) VALUES(?,?,?,?,?,?,?)
        ON CONFLICT(item_id) DO UPDATE SET item_revision=excluded.item_revision,text_hash=excluded.text_hash,checked_through=excluded.checked_through,
          outcome=excluded.outcome,parts_json=excluded.parts_json,checked_at=excluded.checked_at`)
        .run(card.id, card.revision, card.hash, card.cursor, outcome, JSON.stringify(kept), now().toISOString());
      return 'stored';
    });
    if (result === 'consent_changed' || result === 'date_lost') throw new Stop(result);
    counts[result === 'discarded' ? 'discarded' : outcome]++;
  };

  type Waiting = { card: LookBackCard; outcome: 'closed' | 'verify'; basis: Basis; parts: Part[] };
  const waiting: Record<Basis, Waiting[]> = { evidence: [], nothing_required: [] };
  const byId = new Map(turns.map(turn => [turn.id, turn]));
  const check = async (basis: Basis) => {
    const next = waiting[basis].slice(0, LOOK_BACK_LIMITS.check);
    const { prompt, batch } = basis === 'evidence' ? buildCheckPrompt(next, byId) : buildOwnTextPrompt(next);
    waiting[basis].splice(0, batch.length);
    const answer = readAnswer(await ask(prompt));
    if (!answer) { counts.failed++; return; }
    for (const entry of batch) {
      const verdicts = answer.filter(row => row.id === entry.card.id);
      if (!verdicts.length || verdicts.some(row => typeof row.ok !== 'boolean')) { counts.unanswered++; continue; }
      if (verdicts.every(row => row.ok === true)) { await store(entry.card, entry.outcome, entry.parts); continue; }
      counts.objected++;
      await store(entry.card, 'open', entry.parts.map(part => ({ ...part, accepted: false })));
    }
  };
  const room = (before: number, more: number) => counts.calls + before + checksNeeded(waiting.evidence.length, waiting.nothing_required.length, more) <= LOOK_BACK_LIMITS.calls
    && Date.now() - began < LOOK_BACK_LIMITS.judgeUntilMs;

  let reason: string | null = null;
  try {
    const itemFiles = db.prepare('SELECT t.edited_files_json AS f FROM progress_item_turns it JOIN progress_turns t ON t.id=it.turn_id WHERE it.item_id=?');
    const words = new Map<number, Set<string>>();
    const projects = new Map<number, LookBackCard[]>();
    for (const card of cards) projects.set(card.project_id, [...(projects.get(card.project_id) ?? []), card]);
    outer: for (const group of projects.values()) for (let start = 0; start < group.length; start += LOOK_BACK_LIMITS.find) {
      let chunk = group.slice(start, start + LOOK_BACK_LIMITS.find);
      for (const card of chunk.filter(card => !card.done.trim())) { card.cursor = at(card.later.at(-1)!); await store(card, 'insufficient', []); }
      chunk = chunk.filter(card => card.done.trim());
      if (!chunk.length) continue;
      const from = Math.min(...chunk.map(card => card.cursor));
      const found = buildFindPrompt(chunk, [...new Map(chunk.flatMap(card => card.later).filter(t => at(t) > from).map(t => [t.id, t])).values()].sort((a, b) => at(a) - at(b) || a.id - b.id));
      const last = at(found.turns.at(-1)!);
      // A card whose unchecked turns did not fit this time stays eligible.
      chunk = chunk.filter(card => card.cursor < last && card.later.some(t => at(t) > card.cursor && at(t) <= last));
      if (!chunk.length) continue;
      if (found.turns.length <= 8) for (const card of chunk) card.picks = found.turns.map(t => t.id);
      else {
        if (!room(2, Math.min(chunk.length, LOOK_BACK_LIMITS.judge))) break outer;
        const answer = readAnswer(await ask(found.prompt));
        if (!answer) { counts.failed++; continue; }
        const listed = new Set(found.turns.map(t => t.id));
        for (const card of chunk) {
          const ids = answer.filter(row => row.id === card.id).flatMap(row => Array.isArray(row.turns) ? row.turns : []);
          card.picks = [...new Set(ids.map(id => Number(String(id).replace(/^T/, ''))))].filter(id => listed.has(id)).slice(0, 8);
        }
      }
      for (const card of chunk) {
        let read = 0;
        for (const turn of card.later) if (!words.has(turn.id)) {
          words.set(turn.id, wordsOf(`${turn.request} ${turn.reply}`));
          if (++read % 50 === 0) await new Promise<void>(resolve => { setImmediate(resolve); });
        }
        const files = new Set((itemFiles.all(card.id) as { f: string | null }[]).flatMap(row => fileHashes(row.f)));
        const later = new Set(card.later.map(t => t.id));
        card.picks = [...new Set([...card.accepted.map(part => part.turn_id!), ...card.picks, ...overlapTurns(card, words, files)])].filter(id => later.has(id));
        card.cursor = Math.max(card.cursor, last);
      }
      for (let next = 0; next < chunk.length;) {
        const { prompt, batch, supplied } = buildJudgePrompt(chunk.slice(next, next + LOOK_BACK_LIMITS.judge), byId);
        next += batch.length;
        if (!room(1, batch.length)) break outer;
        const answer = readAnswer(await ask(prompt));
        if (!answer) { counts.failed++; continue; }
        for (const card of batch) {
          const rows = answer.filter(row => row.id === card.id);
          if (rows.length !== 1) { counts.unanswered++; continue; }
          const { parts, recorded } = readJudgement(rows[0]!, card, supplied);
          const { outcome, basis } = conclude(card, parts, recorded);
          if (outcome === 'closed' || outcome === 'verify') waiting[basis].push({ card, outcome, basis, parts });
          else await store(card, outcome, parts);
        }
        for (const basis of ['evidence', 'nothing_required'] as const) while (waiting[basis].length >= LOOK_BACK_LIMITS.check) await check(basis);
      }
    }
    for (const basis of ['evidence', 'nothing_required'] as const) while (waiting[basis].length) await check(basis);
  } catch (error) { reason = error instanceof Stop ? error.reason : busy(error) ? 'database_busy' : 'look_back_failed'; }
  try {
    await write(() => db.prepare('UPDATE progress_look_back_runs SET ended_at=?,reason=?,counts_json=? WHERE date=? AND owner=?').run(now().toISOString(), reason, JSON.stringify(counts), options.date, owner));
  } catch { reason ??= 'database_busy'; }
  return { started: true, reason, counts };
}

const masked = (text: string) => { const result = maskConversationText(text); return result.ok ? result.value : ''; };
